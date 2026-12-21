import type { CopyAudit, Label, Requirement, Span } from "../types.js";

const wordPattern = /[\p{L}\p{N}\p{M}]+(?:\.[\p{L}\p{N}\p{M}]+)*(?:\+{1,2}|#)?/gu;
function words(text: string) {
  return Array.from(text.matchAll(wordPattern), (m) => ({
    word: m[0].normalize("NFC").toLowerCase(), start: m.index, end: m.index + m[0].length,
  }));
}
const key = (tokens: ReturnType<typeof words>) => tokens.map(({ word }) => word).join(" ");
const overlaps = (a: Span, b: Span) => a.charStart < b.charEnd && b.charStart < a.charEnd;

export interface CopyInput { reqId: string; label: Label; evidenceSpans: readonly Span[] }

export function auditCopy(resume: string, job: string, requirements: Requirement[], findings: CopyInput[]): CopyAudit {
  const jdGrams = new Set<string>();
  for (const line of [...job.split(/\r?\n/), ...requirements.map(({ quote }) => quote)]) {
    const tokens = words(line);
    for (let i = 0; i + 8 <= tokens.length; i++) jdGrams.add(key(tokens.slice(i, i + 8)));
  }
  const copiedSpans: CopyAudit["copiedSpans"] = [];
  const stuffingHits: { span: Span; reqId: string }[] = [];
  const tokens = words(resume);
  const span = (first: number, end: number) => {
    const charStart = tokens[first].start;
    const charEnd = tokens[end - 1].end;
    return { quote: resume.slice(charStart, charEnd), charStart, charEnd };
  };
  let lastEnd = 0;
  let first = 0;
  for (let i = 0; i + 8 <= tokens.length; i++) {
    if (!jdGrams.has(key(tokens.slice(i, i + 8)))) continue;
    if (lastEnd && i >= lastEnd) {
      copiedSpans.push({ ...span(first, lastEnd), kind: "verbatim" });
      lastEnd = 0;
    }
    if (!lastEnd) first = i;
    lastEnd = i + 8;
  }
  if (lastEnd) copiedSpans.push({ ...span(first, lastEnd), kind: "verbatim" });
  const hits = requirements.flatMap(({ reqId, quote }) => {
    const phrase = words(quote);
    if (phrase.length < 2) return [];
    const normalized = key(phrase);
    return tokens.flatMap((token, i) => token.word === phrase[0].word && key(tokens.slice(i, i + phrase.length)) === normalized
      ? [{ span: span(i, i + phrase.length), reqId, phrase: normalized, first: i, end: i + phrase.length }] : []);
  }).sort((a, b) => a.span.charStart - b.span.charStart);
  let stuff: Span | undefined;
  for (const [index, hit] of hits.entries()) {
    const limit = hit.span.charStart + 500;
    const window = [];
    for (let i = index; i < hits.length && hits[i].span.charStart < limit; i++) {
      if (hits[i].span.charEnd <= limit) window.push(hits[i]);
    }
    if (new Set(window.map(({ phrase }) => phrase)).size < 6) continue;
    const covered = new Set<number>();
    for (const range of window) for (let i = range.first; i < range.end; i++) covered.add(i);
    if (covered.size / (Math.max(...window.map(({ end }) => end)) - hit.first) < 0.6) continue;
    const start = hit.span.charStart;
    const end = Math.max(...window.map(({ span }) => span.charEnd));
    if (!stuff || start >= stuff.charEnd) {
      if (stuff) copiedSpans.push({ ...stuff, kind: "stuffing" });
      stuff = { charStart: start, charEnd: end, quote: resume.slice(start, end) };
    } else {
      stuff.charEnd = Math.max(stuff.charEnd, end);
      stuff.quote = resume.slice(stuff.charStart, stuff.charEnd);
    }
    stuffingHits.push(...window);
  }
  if (stuff) copiedSpans.push({ ...stuff, kind: "stuffing" });
  const flaggedRequirementIds = findings.filter(({ reqId, label, evidenceSpans }) => {
    if (label !== "supported" || !evidenceSpans.length) return false;
    const isCopyOverlap = (evidence: Span) =>
      copiedSpans.some((copy) => copy.kind === "verbatim" && overlaps(copy, evidence)) ||
      stuffingHits.some((hit) => hit.reqId === reqId && overlaps(hit.span, evidence));
    if (isCopyOverlap(evidenceSpans[0])) return true;
    const masses = evidenceSpans.map((span) => ("attentionMass" in span ? Number((span as { attentionMass?: number }).attentionMass ?? 0) : 0));
    const total = masses.reduce((sum, mass) => sum + (Number.isFinite(mass) ? mass : 0), 0);
    if (total <= 0) return false;
    const overlapping = evidenceSpans.reduce((sum, span, index) =>
      sum + (isCopyOverlap(span) && Number.isFinite(masses[index]) ? masses[index] : 0), 0);
    return overlapping / total >= 0.6;
  }).map(({ reqId }) => reqId);
  const copiedCount = tokens.filter(({ start, end }) => copiedSpans.some(({ charStart, charEnd }) => start < charEnd && end > charStart)).length;
  return { copiedRatio: tokens.length ? copiedCount / tokens.length : 0,
    copiedSpans: copiedSpans.sort((a, b) => a.charStart - b.charStart), flaggedRequirementIds };
}

export function wordCount(text: string): number { return words(text).length; }
