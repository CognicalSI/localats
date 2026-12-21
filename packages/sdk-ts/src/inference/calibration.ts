import { LABELS } from "../types.js";
import type { Confidence, Label, ModelManifest } from "../types.js";

export function softmax(values: number[]): number[] {
  if (!values.length) return [];
  if (!values.every(Number.isFinite)) throw new Error("Reader returned non-finite logits");
  const peak = Math.max(...values);
  const exps = values.map((value) => Math.exp(value - peak));
  const sum = exps.reduce((a, b) => a + b, 0);
  return exps.map((value) => value / sum);
}

export function calibrate(logits: number[], { temperature, classBias }: ModelManifest["calibration"]) {
  if (logits.length !== LABELS.length) throw new Error("Reader must return four support logits per requirement");
  const p = softmax(logits.map((logit, index) => logit / temperature + classBias[index]));
  const probabilities = Object.fromEntries(LABELS.map((label, i) => [label, p[i]])) as Record<Label, number>;
  const entropy = -p.reduce((sum, prob) => sum + (prob ? prob * Math.log(prob) : 0), 0) / Math.log(p.length);
  const confidence: Confidence = entropy <= 0.35 ? "high" : entropy <= 0.7 ? "medium" : "low";
  return { label: LABELS[p.indexOf(Math.max(...p))], probabilities, entropy: Math.max(0, Math.min(1, entropy)), confidence };
}
