from math import exp, isfinite, log

from ..types import LABELS


def softmax(values):
    if not values:
        return []
    if not all(isfinite(value) for value in values):
        raise ValueError("Reader returned non-finite logits")
    peak = max(values)
    exps = [exp(value - peak) for value in values]
    total = sum(exps)
    return [value / total for value in exps]


def calibrate(logits, calibration):
    if len(logits) != len(LABELS):
        raise ValueError("Reader must return four support logits per requirement")
    p = softmax([value / calibration["temperature"] + bias for value, bias in zip(logits, calibration["classBias"])])
    entropy = -sum(prob * log(prob) for prob in p if prob) / log(len(p))
    confidence = "high" if entropy <= 0.35 else "medium" if entropy <= 0.7 else "low"
    return dict(label=LABELS[p.index(max(p))], probabilities=dict(zip(LABELS, p)),
                entropy=max(0., min(1., entropy)), confidence=confidence)
