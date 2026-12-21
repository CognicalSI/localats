from .calibration import softmax
from ..structure.tech_skills import match_tech_skills

_PRECEDENCE = ("contradicted", "supported", "partial", "not_evidenced")


def project_evidence(text, tokens, logits):
    if len(tokens) != len(logits):
        raise ValueError("Evidence logits do not align with resume tokens")
    if not tokens:
        return []
    weights = softmax(logits)
    evidence = []
    cursor = offset = 0
    for line, raw in enumerate(text.split("\n"), 1):
        start = max(tokens[0].start, offset + len(raw) - len(raw.lstrip()))
        end = min(tokens[-1].end, offset + len(raw.rstrip()))
        offset += len(raw) + 1
        if end <= start:
            continue
        while cursor < len(tokens) and tokens[cursor].end <= start:
            cursor += 1
        mass, peak = 0., 0.
        i = cursor
        while i < len(tokens) and tokens[i].start < end:
            if tokens[i].end > tokens[i].start:
                mass += weights[i]
                peak = max(peak, weights[i])
            i += 1
        if mass > 0:
            evidence.append(dict(quote=text[start:end], charStart=start, charEnd=end,
                                 lineNumber=line, attentionMass=min(1., mass), source="neural", neuralRank=mass + peak))
    return sorted(evidence, key=lambda row: -row["neuralRank"])


def select_evidence(spans, skill_ids):
    ordered = sorted(spans, key=lambda span: -span.get("neuralRank", span["attentionMass"]))
    selected, covered = [], set()
    for span in ordered:
        if any(row["charStart"] < span["charEnd"] and span["charStart"] < row["charEnd"] for row in selected):
            continue
        ids = {row["id"] for row in match_tech_skills(span["quote"]) if row["id"] in skill_ids}
        if span["attentionMass"] < ordered[0]["attentionMass"] * 0.25 and not ids - covered:
            continue
        selected.append({key: value for key, value in span.items() if key != "neuralRank"})
        covered.update(ids)
        if len(selected) == 3:
            break
    return selected


def merge_predictions(predictions, skill_ids):
    if not predictions:
        raise ValueError("No window predictions to merge")
    best_by_label = {}
    for prediction in predictions:
        current = best_by_label.get(prediction["label"])
        if current is None or prediction["probabilities"][prediction["label"]] > current["probabilities"][current["label"]]:
            best_by_label[prediction["label"]] = prediction
    contradicted = best_by_label.get("contradicted")
    supported = best_by_label.get("supported")
    partial = best_by_label.get("partial")
    not_evidenced = best_by_label.get("not_evidenced")
    winner = None
    if contradicted is not None:
        p_contra = contradicted["probabilities"]["contradicted"]
        if not (p_contra < 0.5 and supported is not None
                and supported["probabilities"]["supported"] > p_contra):
            winner = contradicted
    if winner is None:
        if supported is not None:
            if partial is not None:
                p_sup = supported["probabilities"]["supported"]
                p_part = supported["probabilities"]["partial"]
                # Temperature scaling (T_cal = 1.253) flattens calibrated probabilities, so the
                # old 0.55/0.10 gate demoted long-context middle-window Supported predictions
                # (p_sup 0.51-0.53 with p_part 0.47-0.49) to Partial. Use 0.50/0.05 instead.
                winner = supported if p_sup >= 0.50 or p_sup - p_part >= 0.05 else partial
            else:
                winner = supported
        elif partial is not None:
            winner = partial
        else:
            winner = not_evidenced if not_evidenced is not None else predictions[0]
    best = dict(winner)
    del best["evidence"]
    label = best["label"]
    candidates = [span for row in predictions
                  if row["label"] == label or label == "supported" and row["label"] == "partial"
                  for span in row["evidence"]]
    return dict(best, evidenceSpans=[] if label == "not_evidenced" else select_evidence(candidates, skill_ids))
