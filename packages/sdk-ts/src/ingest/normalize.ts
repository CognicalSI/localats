const ligatures = ["ff", "fi", "fl", "ffi", "ffl", "st", "st"];

export function normalizeText(text: string): string {
  return text.replace(/\r\n?/g, "\n")
    .replace(/[\u00ad\u200b-\u200d\u2060\ufeff]/g, "")
    .replace(/\u00a0/g, " ")
    .replace(/[\ufb00-\ufb06]/g, (char) => ligatures[char.charCodeAt(0) - 0xfb00])
    .normalize("NFC");
}

export interface NormalizedTextOffsets {
  text: string;
  /** Per UTF-16 code unit of normalized text, the raw [start, end) UTF-16 span. */
  offsets: Array<[number, number]>;
}

/** NFC-normalize while retaining raw UTF-16 source spans for anchoring normalized substrings. */
export function normalizeWithOffsets(text: string): NormalizedTextOffsets {
  const entries: Array<{ text: string; start: number; end: number }> = [];
  for (let index = 0; index < text.length;) {
    const codePoint = text.codePointAt(index)!;
    const char = String.fromCodePoint(codePoint);
    const length = char.length;
    if (char === "\r") {
      if (text[index + 1] === "\n") {
        entries.push({ text: "\n", start: index, end: index + 2 });
        index += 2;
      } else {
        entries.push({ text: "\n", start: index, end: index + 1 });
        index += 1;
      }
    } else if (/[\u00ad\u200b-\u200d\u2060\ufeff]/u.test(char)) {
      index += length;
    } else if (char >= "\ufb00" && char <= "\ufb06") {
      for (const output of ligatures[char.charCodeAt(0) - 0xfb00]) {
        entries.push({ text: output, start: index, end: index + length });
      }
      index += length;
    } else if (char === "\u00a0") {
      entries.push({ text: " ", start: index, end: index + length });
      index += length;
    } else {
      entries.push({ text: char, start: index, end: index + length });
      index += length;
    }
  }
  const raw = entries.map((entry) => entry.text).join("");
  const normalized = raw.normalize("NFC");
  if (normalized === raw) {
    const offsets: Array<[number, number]> = [];
    for (const entry of entries) {
      for (let i = 0; i < entry.text.length; i++) offsets.push([entry.start, entry.end]);
    }
    return { text: raw, offsets };
  }
  const chars: string[] = [];
  const offsets: Array<[number, number]> = [];
  const preStarts: number[] = [];
  const preEnds: number[] = [];
  let preCursor = 0;
  for (const entry of entries) {
    preStarts.push(preCursor);
    preCursor += entry.text.length;
    preEnds.push(preCursor);
  }
  const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
  for (const { segment, index } of segmenter.segment(raw)) {
    const value = segment.normalize("NFC");
    let first = 0;
    while (first < entries.length && preEnds[first] <= index) first++;
    let last = first;
    while (last < entries.length && preStarts[last] < index + segment.length) last++;
    const rawStart = entries[first]?.start ?? index;
    const rawEnd = entries[last - 1]?.end ?? index + segment.length;
    for (const char of value) {
      chars.push(char);
      for (let i = 0; i < char.length; i++) offsets.push([rawStart, rawEnd]);
    }
  }
  return { text: chars.join(""), offsets };
}
