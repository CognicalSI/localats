import type { BpeToken } from "../tokenizer/bpe-tokenizer.js";

export interface Window { tokenStart: number; tokenEnd: number; charStart: number; charEnd: number }

export function planWindows(text: string, tokens: BpeToken[], capacity: number, overlap = 256): Window[] {
  if (!Number.isInteger(capacity) || capacity < 1) throw new RangeError("Resume token capacity must be positive");
  const ends = new Set<number>();
  const boundaries = Array.from(text.matchAll(/\n+|[.!?](?=\s|$)/g), (m) => m.index + m[0].length);
  let cursor = 0;
  for (const boundary of boundaries) {
    while (cursor < tokens.length && tokens[cursor].charEnd <= boundary) cursor++;
    if (cursor) ends.add(cursor);
  }
  const windows: Window[] = [];
  for (let start = 0; start < tokens.length;) {
    const limit = Math.min(tokens.length, start + capacity);
    let end = limit;
    if (limit < tokens.length) {
      while (end > start && !ends.has(end)) end--;
      if (end === start) end = limit;
    }
    windows.push({ tokenStart: start, tokenEnd: end, charStart: tokens[start].charStart, charEnd: tokens[end - 1].charEnd });
    if (end === tokens.length) break;
    const configured = Math.max(0, Number.isInteger(overlap) ? overlap : 0);
    const earliest = Math.max(start + 1, end - Math.min(configured, Math.floor(capacity / 2)));
    let next = earliest;
    while (next < end && !ends.has(next)) next++;
    start = next < end ? next : earliest;
    if (start >= end) start = end;
  }
  return windows;
}
