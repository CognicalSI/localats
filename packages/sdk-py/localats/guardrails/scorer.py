from math import floor

from ..types import Score
from .tenure_guard import alternative


def score_coverage(findings, policy="strict", coverage=None):
    if policy not in ("strict", "balanced"):
        raise ValueError("Unknown LocalATS scoring policy")
    earned, possible = 0., 0
    required_supported = required_total = preferred_supported = preferred_total = 0
    gaps = []
    for row in findings:
        required = row["necessity"] == "required"
        weight = 2 if required else 1
        label = row["label"]
        supported = label == "supported"
        threshold = bool(row.get("duration")) and not alternative(row["text"])
        possible += weight
        if supported:
            earned += weight
        elif label == "partial" and (not threshold or policy == "balanced"):
            earned += weight * 0.5
        if required:
            required_total += 1
            required_supported += supported
            if not supported:
                gaps.append(dict(reqId=row["reqId"], label=label, reason="duration_threshold" if threshold else "required_gap"))
        else:
            preferred_total += 1
            preferred_supported += supported
    match_score = floor(100 * earned / possible + 0.5) if possible else 0
    coverage = coverage or {}
    coverage_complete = coverage.get("coverageComplete", True) and not coverage.get("omittedMandatoryCount", 0)
    strong = coverage_complete and match_score >= (80 if policy == "strict" else 75) and (
        not gaps if policy == "strict" else all(gap["label"] == "partial" for gap in gaps))
    return Score(match_score, "Strong Match" if strong else "Not Strong Match", earned, possible,
                 required_supported, required_total, preferred_supported, preferred_total, gaps)
