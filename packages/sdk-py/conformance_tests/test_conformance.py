"""Run each versioned fixture case against the pure-stdlib Python SDK."""
from hashlib import sha256
import json
from pathlib import Path
import sys
import unittest

PACKAGE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PACKAGE))

from localats import LocalATS, ByteLevelBpeTokenizer
from localats.guardrails.copy_guard import audit_copy
from localats.guardrails.scorer import score_coverage
from localats.guardrails.skill_guard import production_scope_rescue, skill_guard
from localats.guardrails.tenure_guard import tenure_guard
from localats.inference.calibration import calibrate
from localats.inference.evidence import merge_predictions, project_evidence, select_evidence
from localats.inference.windowing import plan_windows
from localats.normalize import normalize_with_offsets, utf16_offsets, wire_spans
from localats.structure.date_parser import parse_date_ranges
from localats.structure.jd_resolver import resolve_requirements, trim_job
from localats.structure.tech_skills import expand_implied_skills, match_tech_skills
from localats.structure.timeline import parse_timeline
from localats.types import ReaderOutput
from localats.pipeline import plan_job_batches
from localats.router import (DEFAULT_PACK_CATALOG, LOCALATS_V1_EXECUTION_PROFILE, assess_language, assess_segment,
                             resolve_model_pack)

FIXTURES = PACKAGE.parent / "spec" / "conformance"
CALIBRATION = dict(temperature=1, classBias=[0, 0, 0, 0])
EVALUATION = "2026-12-18"


class MockReader:
    calibration = CALIBRATION
    max_tokens = 256

    def __init__(self, tokenizer):
        self.tokenizer = tokenizer
        self.calls = []

    def load(self):
        pass

    def dispose(self):
        pass

    def score(self, request):
        self.calls.append(request)
        size, count = len(request.input_ids), len(request.membership)
        return ReaderOutput([[1, 0, 0, 0, 0] for _ in range(size)],
                            [[8, 0, 0, 0] for _ in range(count)],
                            [[0] * size for _ in range(count)])

    def get_info(self):
        return dict(id="localats-v1-fixture", version="1.0.0", backend="mock", runtime="test", sha256="0" * 64)


def run_case(case, fixture):
    kind = case["op"]
    text = case.get("text", "")
    resume = case.get("resume", "")
    job = case.get("job", "")
    tokenizer = ByteLevelBpeTokenizer(fixture.get("tokenizer") or {"model": {"type": "BPE", "vocab": {}}})
    if kind == "tokenize":
        config = dict(fixture["tokenizer"], **case.get("overrides", {}))
        return ByteLevelBpeTokenizer(config).encode_with_offsets(text)
    if kind == "dates":
        return wire_spans(parse_date_ranges(text, EVALUATION), utf16_offsets(text))
    if kind == "timeline":
        return wire_spans(parse_timeline(text, EVALUATION, case.get("uncertain", False)), utf16_offsets(text))
    if kind == "requirements":
        return wire_spans(resolve_requirements(job, case.get("decoded", [])), utf16_offsets(job))
    if kind == "trim":
        job = case["preamble"] * case["repeat"] + job
        tokens = tokenizer.tokenize(job)
        selected = trim_job(job, tokens, case["limit"])
        return dict(total=len(tokens), selected=len(selected),
                    text="".join(getattr(token, "text", None) or job[token.start:token.end] for token in selected))
    if kind == "copy":
        requirements = case.get("requirements") or resolve_requirements(job)
        masses = case.get("attentionMasses", [])
        evidence = [dict(quote=quote, charStart=resume.index(quote), charEnd=resume.index(quote) + len(quote),
                         attentionMass=masses[index] if index < len(masses) else 1)
                    for index, quote in enumerate(case.get("evidence", []))]
        findings = [dict(reqId=row["reqId"], label="supported", evidenceSpans=evidence) for row in requirements]
        return wire_spans(audit_copy(resume, job, requirements, findings), utf16_offsets(resume))
    if kind == "tenure":
        return tenure_guard(case["label"], text, parse_timeline(resume, EVALUATION, case.get("uncertain", False)),
                            {"resume": resume, "denied": bool(case.get("denied", False))})
    if kind == "skills":
        return wire_spans(skill_guard(text, resume), utf16_offsets(resume))
    if kind == "tech_skills":
        matched = [row["id"] for row in match_tech_skills(text)] if text else []
        seed_ids = case.get("ids")
        if seed_ids is None:
            seed_ids = matched
        return {"matched": matched, "expanded": expand_implied_skills(seed_ids)}
    if kind == "production_rescue":
        return production_scope_rescue(text, resume)
    if kind == "normalize_offsets":
        normalized, offsets = normalize_with_offsets(text)
        return {"text": normalized, "offsets": [[start, end] for start, end in offsets]}
    if kind == "windows":
        tokens = tokenizer.tokenize(text)
        return wire_spans(plan_windows(text, tokens, case["capacity"], case["overlap"]), utf16_offsets(text))
    if kind == "evidence":
        tokens = tokenizer.tokenize(text)
        logits = [case["lineLogits"][text.count("\n", 0, token.start)] for token in tokens]
        spans = project_evidence(text, tokens, logits)
        return wire_spans(select_evidence(spans, case.get("skills", [])), utf16_offsets(text))
    if kind == "merge":
        predictions = [dict(calibrate(row["logits"], case.get("calibration", CALIBRATION)), evidence=row["evidence"])
                       for row in case["predictions"]]
        return merge_predictions(predictions, case.get("skills", []))
    if kind == "scoring":
        return score_coverage(case["findings"], case.get("policy", "strict"), case.get("coverage")).to_dict()
    if kind == "pack_catalog":
        return list(DEFAULT_PACK_CATALOG)
    if kind == "resolve_model_pack":
        routing = case["routing"]
        result = resolve_model_pack(routing)
        if result["ok"]:
            result = dict(ok=True, modelId=result["pack"]["id"], routing=result["routing"])
        return dict(jobLanguage=assess_language(routing["jdText"]), jobSegment=assess_segment(routing["jdText"]),
                    **({"resumeLanguage": assess_language(routing["resumeText"])} if routing.get("resumeText") is not None else {}),
                    result=result)
    if kind == "multi_window":
        profile = LOCALATS_V1_EXECUTION_PROFILE
        job_limit = profile["maxTokens"] * 35 // 100
        if "jdTokenTarget" in case:
            job += "x" * (case["jdTokenTarget"] - len(tokenizer.encode(job)))
        job_tokens = tokenizer.tokenize(job)
        batches = [len(batch["tokens"]) for batch in plan_job_batches(job, job_tokens, job_limit)]
        capacity = profile["maxTokens"] - max(batches) - 3
        resume += "x" * (capacity + case["resumeDelta"] - len(tokenizer.encode(resume)))
        resume_tokens = tokenizer.tokenize(resume)
        windows = plan_windows(resume, resume_tokens, capacity, profile["windowOverlapTokens"])

        class WindowReader(MockReader):
            max_tokens = profile["maxTokens"]
            window_max_tokens = profile["windowMaxTokens"]
            window_overlap_tokens = profile["windowOverlapTokens"]

        reader = WindowReader(tokenizer)
        reports = []
        with LocalATS(backend=reader) as ats:
            for policy in case["policies"]:
                report = ats.audit(resume=resume, job_description=job, evaluation_date=EVALUATION, policy=policy).to_dict()
                diagnostics = report["documentDiagnostics"]
                assert diagnostics["windowCount"] == len(windows) and diagnostics["jdTokens"] == max(batches)
                findings = [dict(reqId=f["reqId"], textSha256=sha256(f["text"].encode()).hexdigest(),
                                 necessity=f["necessity"], label=f["label"], probabilities=f["probabilities"],
                                 evidence=[[e["charStart"], e["charEnd"]] for e in f["evidenceSpans"]],
                                 trace=f["trace"]) for f in report["findings"]]
                reports.append(dict(policy=policy, score=report["score"],
                                    coverageComplete=diagnostics["coverageComplete"], findings=findings))
        return dict(jobTokens=len(job_tokens), jobLimit=job_limit, batches=batches, capacity=capacity,
                    resumeTokens=len(resume_tokens), windows=wire_spans(windows, utf16_offsets(resume)),
                    maxObservedInput=max(len(call.input_ids) for call in reader.calls), reports=reports)
    if kind == "audit":
        return LocalATS(backend=MockReader(tokenizer)).audit(resume=resume, job_description=job, evaluation_date=EVALUATION).to_dict()
    raise ValueError(f"Unknown fixture operation {kind}")


def canonical(value):
    if isinstance(value, float):
        return round(value, 12)
    if isinstance(value, list):
        return list(map(canonical, value))
    if isinstance(value, dict):
        return {key: canonical(item) for key, item in value.items()}
    return value


class Conformance(unittest.TestCase):
    def test_frozen_router_data(self):
        fixture = json.loads((FIXTURES / "multi_window_parity.golden.json").read_bytes())
        runtime_data = json.loads((PACKAGE / "localats/router-data.json").read_bytes())
        self.assertEqual(runtime_data, fixture["routerData"])


def _make_test(case, fixture):
    def test(self):
        self.assertEqual(canonical(run_case(case, fixture)), case["expected"])

    return test


for path in sorted(FIXTURES.glob("*.golden.json")):
    data = json.loads(path.read_text(encoding="utf-8"))
    if data["schemaVersion"] != "localats.conformance.v1":
        raise ValueError(f"Unexpected fixture schema in {path.name}")
    for entry in data["cases"]:
        name = "test_" + path.name.split(".")[0] + "_" + entry["id"]
        setattr(Conformance, name.replace("-", "_"), _make_test(entry, data))


class ColonlessHeadingRegression(unittest.TestCase):
    def test_mid_sentence_experience_phrase_is_not_a_heading(self):
        job = ("Designing: Build reliable services. Your experience will be leveraged "
               "to design systems. You will contribute to architecture.")
        self.assertEqual(resolve_requirements(job, []), [])
