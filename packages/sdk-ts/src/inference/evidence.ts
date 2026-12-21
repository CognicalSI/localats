import type { BpeToken } from "../tokenizer/bpe-tokenizer.js";
import type { EvidenceSpan, Label } from "../types.js";
import { matchTechSkills } from "../structure/tech-skills.js";
import { calibrate, softmax } from "./calibration.js";

type RankedSpan = EvidenceSpan & { neuralRank?: number };

export function projectEvidence(text: string, tokens: BpeToken[], logits: number[]): RankedSpan[] {
  if (tokens.length !== logits.length) throw new Error("Evidence logits do not align with resume tokens");
  if (!tokens.length) return [];
  const weights = softmax(logits);
  const lines = text.split("\n");
  let cursor = 0;
  let offset = 0;
  const evidence = [];
  for (const [line, raw] of lines.entries()) {
    const start = Math.max(tokens[0].charStart, offset + raw.length - raw.trimStart().length);
    const end = Math.min(tokens[tokens.length - 1].charEnd, offset + raw.trimEnd().length);
    offset += raw.length + 1;
    if (end <= start) continue;
    while (cursor < tokens.length && tokens[cursor].charEnd <= start) cursor++;
    let mass = 0;
    let peak = 0;
    for (let i = cursor; i < tokens.length && tokens[i].charStart < end; i++) {
      if (tokens[i].charEnd <= tokens[i].charStart) continue;
      mass += weights[i];
      peak = Math.max(peak, weights[i]);
    }
    if (mass > 0) evidence.push({ quote: text.slice(start, end), charStart: start, charEnd: end,
      lineNumber: line + 1, attentionMass: Math.min(1, mass), source: "neural" as const, neuralRank: mass + peak });
  }
  // The peak logit's softmax mass gives it the same scale as the line mass.
  return evidence.sort((a, b) => b.neuralRank - a.neuralRank);
}

export function selectEvidence(spans: RankedSpan[], skillIds: string[]): EvidenceSpan[] {
  const rank = (span: RankedSpan) => span.neuralRank ?? span.attentionMass;
  const ordered = [...spans].sort((a, b) => rank(b) - rank(a));
  const selected: EvidenceSpan[] = [];
  const covered = new Set<string>();
  for (const span of ordered) {
    if (selected.some((row) => row.charStart < span.charEnd && span.charStart < row.charEnd)) continue;
    const ids = matchTechSkills(span.quote).map(({ id }) => id).filter((id) => skillIds.includes(id));
    if (span.attentionMass < ordered[0].attentionMass * 0.25 && !ids.some((id) => !covered.has(id))) continue;
    const { neuralRank: _rank, ...evidence } = span;
    selected.push(evidence);
    ids.forEach((id) => covered.add(id));
    if (selected.length === 3) break;
  }
  return selected;
}

export type Prediction = ReturnType<typeof calibrate> & { evidence: RankedSpan[] };

export function mergePredictions(predictions: Prediction[], skillIds: string[]) {
  if (!predictions.length) throw new Error("No window predictions to merge");
  const bestByLabel = new Map<Label, Prediction>();
  for (const prediction of predictions) {
    const current = bestByLabel.get(prediction.label);
    if (!current || prediction.probabilities[prediction.label] > current.probabilities[current.label]) {
      bestByLabel.set(prediction.label, prediction);
    }
  }
  const contradicted = bestByLabel.get("contradicted");
  const supported = bestByLabel.get("supported");
  const partial = bestByLabel.get("partial");
  const notEvidenced = bestByLabel.get("not_evidenced");
  let winner: Prediction | undefined;
  if (contradicted) {
    const pContra = contradicted.probabilities.contradicted;
    if (!(pContra < 0.5 && supported && supported.probabilities.supported > pContra)) winner = contradicted;
  }
  if (!winner) {
    if (supported) {
      if (partial) {
        const pSup = supported.probabilities.supported;
        const pPart = supported.probabilities.partial;
        // T_cal = 1.253 flattens probabilities; 0.50/0.05 preserves middle-window Supported.
        winner = pSup >= 0.50 || pSup - pPart >= 0.05 ? supported : partial;
      } else winner = supported;
    } else if (partial) winner = partial;
    else winner = notEvidenced ?? predictions[0];
  }
  const { evidence: _evidence, ...best } = winner;
  const candidates = predictions.filter((p) => p.label === winner!.label || winner!.label === "supported" && p.label === "partial");
  return { ...best, evidenceSpans: winner.label === "not_evidenced" ? [] : selectEvidence(candidates.flatMap((p) => p.evidence), skillIds) };
}
