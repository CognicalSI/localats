from math import isfinite
import re

from .normalize import normalize_text, utf16_offsets, wire_spans
from .structure.timeline import parse_timeline
from .structure.jd_resolver import decode_bio, heading_lines, membership_indexes, resolve_requirements
from .inference.windowing import plan_windows
from .inference.calibration import calibrate
from .inference.evidence import merge_predictions, project_evidence
from .guardrails.tenure_guard import tenure_guard
from .guardrails.skill_guard import production_scope_rescue, skill_guard
from .guardrails.copy_guard import audit_copy, word_count
from .guardrails.scorer import score_coverage
from .types import AuditReportV1, Finding, ReaderInput


def plan_job_batches(job, tokens, limit):
    limit = max(1, int(limit))
    if len(tokens) <= limit:
        return [{"tokens": list(tokens)}]
    heading_ranges = heading_lines(job)
    blocks = []
    previous = None
    pending_blank = False
    for match in re.finditer(r"[^\r\n]*(?:\r?\n|$)", job):
        raw = match[0]
        if not raw or match.start() >= len(job):
            continue
        start = match.start()
        end = start + len(raw)
        content = re.sub(r"\r?\n$", "", raw)
        text = content.strip()
        if not text:
            if previous is not None:
                previous["end"] = end
            pending_blank = True
            continue
        heading = any(r["charStart"] < end and r["charEnd"] > start for r in heading_ranges)
        lower_start = bool(text[0].islower())
        if (previous is not None and not pending_blank and lower_start and not heading
                and not previous["text"].endswith((".", "!", "?"))):
            previous["end"] = end
            previous["text"] = previous["text"] + " " + text
            pending_blank = False
            continue
        block = {"start": start if blocks else 0, "end": end, "text": text, "heading": heading}
        blocks.append(block)
        previous = block
        pending_blank = False
    if previous is not None:
        previous["end"] = len(job)
    with_tokens = []
    for block in blocks:
        block_tokens = [token for token in tokens if block["start"] <= token.start < block["end"]]
        if block_tokens:
            with_tokens.append(dict(block, tokens=block_tokens))
    if not with_tokens:
        return [{"tokens": list(tokens[i:i + limit])} for i in range(0, len(tokens), limit)]
    resolved = resolve_requirements(job)
    priority_blocks = [block for block in with_tokens
                       if block["heading"] or any(block["start"] < req["charEnd"] and block["end"] > req["charStart"]
                                                  for req in resolved)]
    selected_blocks = priority_blocks or with_tokens
    batches = []
    current = None
    active_heading = []
    for block in selected_blocks:
        if block["heading"] and len(block["tokens"]) <= limit:
            active_heading = block["tokens"]
        prefix = [] if block["heading"] else active_heading
        if current is not None and len(current) + len(block["tokens"]) <= limit:
            current.extend(block["tokens"])
            continue
        if current:
            batches.append({"tokens": current})
            current = None
        if len(block["tokens"]) <= limit:
            use_prefix = prefix if prefix and len(prefix) + len(block["tokens"]) <= limit else []
            current = list(use_prefix) + list(block["tokens"])
            continue
        use_prefix = prefix if prefix and len(prefix) < limit else []
        capacity = max(1, limit - len(use_prefix))
        for offset in range(0, len(block["tokens"]), capacity):
            chunk = block["tokens"][offset:offset + capacity]
            batches.append({"tokens": list(use_prefix) + list(chunk)})
    if current:
        batches.append({"tokens": current})
    return batches or [{"tokens": list(tokens[:limit])}]


def audit(backend, resume, job, evaluation_date, policy, cancellation, *,
          annotated_requirements=None, observe_neural=None):
    if policy not in ("strict", "balanced"):
        raise ValueError("Unknown LocalATS scoring policy")
    if isinstance(resume, bytes):
        resume = resume.decode("utf-8")
    resume = normalize_text(resume)
    job = normalize_text(job)
    timeline = parse_timeline(resume, evaluation_date)
    if not job.strip() or not resume.strip():
        raise ValueError("Provide resume text and a job description")
    tokenizer = backend.tokenizer
    all_job_tokens = tokenizer.tokenize(job)
    resume_tokens = tokenizer.tokenize(resume)
    budget = min(7999, backend.max_tokens)
    job_limit = min(2048, (budget * 35) // 100)
    job_batches = plan_job_batches(job, all_job_tokens, job_limit)
    max_job_tokens = max((len(batch["tokens"]) for batch in job_batches), default=0)
    base_capacity = budget - max_job_tokens - 3
    window_limit = getattr(backend, "window_max_tokens", None)
    if window_limit is None:
        window_limit = getattr(backend, "windowMaxTokens", None)
    if window_limit:
        window_limit = min(base_capacity, int(window_limit))
    else:
        window_limit = base_capacity
    overlap = getattr(backend, "window_overlap_tokens", None)
    if overlap is None:
        overlap = getattr(backend, "windowOverlapTokens", None)
    if overlap is None or not isinstance(overlap, int) or overlap < 0:
        overlap = 256
    windows = plan_windows(resume, resume_tokens, window_limit, overlap)
    if not windows or not any(batch["tokens"] for batch in job_batches):
        raise ValueError("Both documents must contain model tokens")
    diagnostics = dict(resumeWords=word_count(resume), resumeTokens=len(resume_tokens),
                       jdTokens=(len(job_batches[0]["tokens"]) if len(job_batches) == 1 else max_job_tokens),
                       windowCount=len(windows), warnings=[])
    if len(all_job_tokens) > job_limit or len(job_batches) > 1:
        diagnostics["jdTrimmedFromTokens"] = len(all_job_tokens)
        diagnostics["warnings"].append("jd_trimmed")

    def prepare(window, batch_tokens, specs):
        ids = [tokenizer.cls_id, *(token.id for token in batch_tokens), tokenizer.sep_id,
               *(token.id for token in resume_tokens[window["tokenStart"]:window["tokenEnd"]]), tokenizer.sep_id]
        indexes = [membership_indexes(row, batch_tokens) for row in specs] if specs else [[-1]]
        membership = []
        for row in indexes:
            mask = [0.] * len(ids)
            for index in row:
                mask[index + 1] = 1 / len(row)
            membership.append(mask)
        return ReaderInput(ids, len(batch_tokens) + 2, membership)

    def run(window, batch_tokens, specs):
        request = prepare(window, batch_tokens, specs)
        cancellation()
        output = backend.score(request)
        cancellation()
        n, r = len(request.input_ids), len(request.membership)
        for matrix, height, width in (
            (output.bio, n, 5), (output.support, r, 4), (output.evidence, r, n)
        ):
            if len(matrix) != height or any(len(row) != width or not all(map(isfinite, row)) for row in matrix):
                raise ValueError("Reader returned invalid BIO, support, or evidence logits")
        return output

    first_window = windows[0]
    predictions = []
    if len(job_batches) == 1:
        batch_tokens = job_batches[0]["tokens"]
        if annotated_requirements is None:
            first = run(first_window, batch_tokens, [])
            resolved = resolve_requirements(job, decode_bio(job, batch_tokens, first.bio))
        else:
            resolved = annotated_requirements
        specs = [req for req in resolved if membership_indexes(req, batch_tokens)]
        omitted = len(resolved) - len(specs)
        spec_ids = {id(req) for req in specs}
        omitted_mandatory = sum(1 for req in resolved
                                if id(req) not in spec_ids and req.get("necessity") == "required")
        if len(specs) != len(resolved):
            diagnostics["warnings"].append("requirements_outside_model_context")
        if not specs:
            diagnostics["warnings"].append("no_requirements_resolved")
        predictions = [[] for _ in specs]
        if specs:
            for window in windows:
                result = run(window, batch_tokens, specs)
                tokens = resume_tokens[window["tokenStart"]:window["tokenEnd"]]
                resume_start = len(batch_tokens) + 2
                for r in range(len(predictions)):
                    evidence = project_evidence(resume, tokens,
                                                result.evidence[r][resume_start:resume_start + len(tokens)])
                    predictions[r].append(dict(calibrate(result.support[r], backend.calibration), evidence=evidence))
    else:
        first_batch = job_batches[0]
        if annotated_requirements is None:
            rule_resolved = resolve_requirements(job)
            initial = [req for req in rule_resolved if membership_indexes(req, first_batch["tokens"])]
            first = run(first_window, first_batch["tokens"], initial)
            resolved = resolve_requirements(job, decode_bio(job, first_batch["tokens"], first.bio))
        else:
            resolved = annotated_requirements
        scored_resolved_indexes = []
        batch_resolved_indexes = [[] for _ in job_batches]
        for index, req in enumerate(resolved):
            batch_index = next((i for i, batch in enumerate(job_batches)
                                if membership_indexes(req, batch["tokens"])), None)
            if batch_index is not None:
                scored_resolved_indexes.append(index)
                batch_resolved_indexes[batch_index].append(index)
        specs = [resolved[index] for index in scored_resolved_indexes]
        score_positions = {resolved_index: position for position, resolved_index in enumerate(scored_resolved_indexes)}
        omitted = len(resolved) - len(specs)
        scored_set = set(scored_resolved_indexes)
        omitted_mandatory = sum(1 for index, req in enumerate(resolved)
                                if index not in scored_set and req.get("necessity") == "required")
        if len(specs) != len(resolved):
            diagnostics["warnings"].append("requirements_outside_model_context")
        if not specs:
            diagnostics["warnings"].append("no_requirements_resolved")
        predictions = [[] for _ in specs]
        for batch_index, resolved_indexes in enumerate(batch_resolved_indexes):
            if not resolved_indexes:
                continue
            batch_tokens = job_batches[batch_index]["tokens"]
            batch_specs = [resolved[index] for index in resolved_indexes]
            for window in windows:
                result = run(window, batch_tokens, batch_specs)
                tokens = resume_tokens[window["tokenStart"]:window["tokenEnd"]]
                resume_start = len(batch_tokens) + 2
                for local_index, resolved_index in enumerate(resolved_indexes):
                    position = score_positions[resolved_index]
                    evidence = project_evidence(
                        resume, tokens,
                        result.evidence[local_index][resume_start:resume_start + len(tokens)])
                    predictions[position].append(
                        dict(calibrate(result.support[local_index], backend.calibration), evidence=evidence))
    diagnostics["scoredRequirements"] = len(specs)
    diagnostics["omittedRequirements"] = omitted
    diagnostics["omittedMandatoryCount"] = omitted_mandatory
    diagnostics["coverageComplete"] = omitted == 0
    skills = [skill_guard(row["quote"], resume) for row in specs]
    findings = []
    neural_findings = []
    for spec, skill, prediction in zip(specs, skills, predictions):
        neural = merge_predictions(prediction, [item["id"] for item in skill["subSkills"]])
        if observe_neural is not None:
            neural_findings.append(dict(reqId=spec["reqId"], label=neural["label"],
                                        evidenceSpans=neural["evidenceSpans"]))
        tenure = tenure_guard(neural["label"], spec["quote"], timeline, {
            "resume": resume,
            "requiredSkillIds": [item["id"] for item in skill["subSkills"]],
            "denied": bool(skill["denials"]),
        })
        rules = ([tenure["rule"]] if "rule" in tenure else []) + skill["rules"]
        label = tenure["label"]
        if label == "supported" and "non_production_scope_cap" in rules:
            label = "partial"
        evidence = neural["evidenceSpans"]
        if skill["denials"]:
            label, evidence = "contradicted", skill["denials"]
            rules.append("explicit_skill_denial")
        if (label == "partial" and len(prediction) > 1 and not skill["denials"]
                and not any(rule.startswith("tenure_") for rule in rules)
                and production_scope_rescue(spec["quote"], resume)):
            label = "supported"
            rules.append("production_scope_rescue")
        findings.append(dict(neural, reqId=spec["reqId"], text=spec["quote"], necessity=spec["necessity"],
                             label=label, subSkills=skill["subSkills"], duration=tenure.get("duration"),
                             evidenceSpans=evidence,
                             trace=dict(neuralLabel=neural["label"], rulesApplied=rules, finalLabel=label)))
    if observe_neural is not None:
        observe_neural(resume, job, specs, neural_findings)
    copy = audit_copy(resume, job, specs, findings)
    for row in findings:
        if row["reqId"] in copy["flaggedRequirementIds"]:
            row["label"] = row["trace"]["finalLabel"] = "partial"
            row["trace"]["rulesApplied"].append("jd_copy_cap")
    offsets = utf16_offsets(resume)
    score = score_coverage(findings, policy, {
        "coverageComplete": diagnostics["coverageComplete"],
        "omittedMandatoryCount": omitted_mandatory,
    })
    return AuditReportV1(backend.get_info(), evaluation_date, diagnostics, wire_spans(timeline, offsets),
                         wire_spans(copy, offsets), score,
                         [Finding(**wire_spans(row, offsets)) for row in findings])
