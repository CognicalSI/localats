/**
 * Pure-TypeScript HuggingFace ByteLevel BPE tokenizer (zero external dependencies).
 *
 * Supports standard `tokenizer.json` files with `model.type === "BPE"`:
 *   - `model.vocab` (token -> id)
 *   - `model.merges` in both `"a b"` string and `["a", "b"]` tuple formats
 *   - `added_tokens` / vocab special-token lookup for `[CLS]` / `[SEP]` or `<s>` / `</s>`
 *   - GPT-2/GPT-NeoX `bytesToUnicode()` UTF-8 byte encoding
 *   - Standard ByteLevel regex pre-tokenization
 *   - Exact BPE merge-rank loop with character offsets back into the original string
 *
 * `encodeWithOffsets(text)` returns tokens without adding CLS/SEP; the ONNX encoder
 * places `clsTokenId` / `sepTokenId` around the JD and resume segments explicitly.
 */

export interface BpeToken {
  id: number;
  /** Exact original input substring covered by this token (`text.slice(charStart, charEnd)`). */
  text: string;
  charStart: number;
  charEnd: number;
  byteStart: number;
  byteEnd: number;
}

export interface PreToken {
  text: string;
  charStart: number;
  charEnd: number;
}

export const DEFAULT_CLS_TOKEN_ID = 50281;
export const DEFAULT_SEP_TOKEN_ID = 50282;

const CLS_CANDIDATES = ["[CLS]", "<s>", "<|startoftext|>"];
const SEP_CANDIDATES = ["[SEP]", "</s>", "<|endoftext|>"];
const UNK_CANDIDATES = ["[UNK]", "<unk>", "<|endoftext|>"];

// Standard GPT-2 / GPT-NeoX ByteLevel pre-tokenization regex.
const PRETOKENIZE_RE =
  /'s|'t|'re|'ve|'m|'ll|'d| ?\p{L}+| ?\p{N}+| ?[^\p{White_Space}\p{L}\p{N}]+|\p{White_Space}+(?![^\p{White_Space}])|\p{White_Space}+/gu;

let cachedByteMap: Record<number, string> | null = null;

/** GPT-2/GPT-NeoX `bytes_to_unicode()` mapping for UTF-8 bytes 0..255. */
export function bytesToUnicode(): Record<number, string> {
  if (cachedByteMap) return cachedByteMap;
  const bs: number[] = [];
  for (let i = 33; i <= 126; i += 1) bs.push(i);
  for (let i = 161; i <= 172; i += 1) bs.push(i);
  for (let i = 174; i <= 255; i += 1) bs.push(i);
  const cs = bs.slice();
  let n = 0;
  for (let b = 0; b < 256; b += 1) {
    if (!bs.includes(b)) {
      bs.push(b);
      cs.push(256 + n);
      n += 1;
    }
  }
  const map: Record<number, string> = {};
  for (let i = 0; i < bs.length; i += 1) {
    map[bs[i]] = String.fromCharCode(cs[i]);
  }
  cachedByteMap = map;
  return map;
}

/** Standard ByteLevel regex pre-tokenization with original character offsets. */
export function preTokenizeByteLevel(text: string): PreToken[] {
  const source = String(text ?? "");
  if (!source) return [];
  const re = new RegExp(PRETOKENIZE_RE.source, PRETOKENIZE_RE.flags);
  const out: PreToken[] = [];
  let match: RegExpExecArray | null;
  while ((match = re.exec(source)) !== null) {
    if (!match[0]) {
      re.lastIndex += 1;
      continue;
    }
    out.push({
      text: match[0],
      charStart: match.index,
      charEnd: match.index + match[0].length,
    });
  }
  return out;
}

interface ByteSymbol {
  token: string;
  charStart: number;
  charEnd: number;
}

interface TokenizerJsonShape {
  model?: {
    type?: string;
    vocab?: Record<string, number>;
    merges?: Array<string | [string, string]>;
    unk_token?: string | null;
    dropout?: number | null;
    continuing_subword_prefix?: string | null;
    end_of_word_suffix?: string | null;
    fuse_unk?: boolean;
    byte_fallback?: boolean;
    ignore_merges?: boolean;
  };
  pre_tokenizer?: unknown;
  normalizer?: { type?: string };
  added_tokens?: Array<{
    id?: number;
    content?: string;
    lstrip?: boolean;
    rstrip?: boolean;
    single_word?: boolean;
    normalized?: boolean;
  }>;
}

function hasByteLevelAddPrefixSpace(node: unknown): boolean {
  if (!node || typeof node !== "object") return false;
  if (Array.isArray(node)) return node.some((entry) => hasByteLevelAddPrefixSpace(entry));
  const record = node as Record<string, unknown>;
  const type = typeof record.type === "string" ? record.type.toLowerCase() : "";
  if (type === "bytelevel" && record.add_prefix_space === true) return true;
  if (type === "sequence") {
    const nested = record.pretokenizers ?? record.pre_tokenizers;
    if (Array.isArray(nested)) return nested.some((entry) => hasByteLevelAddPrefixSpace(entry));
  }
  return false;
}

function mergeKey(a: string, b: string): string {
  return `${a}\u0000${b}`;
}

function lookupTokenId(map: Map<string, number>, candidates: readonly string[]): number | null {
  for (const candidate of candidates) {
    const id = map.get(candidate);
    if (id !== undefined) return id;
  }
  return null;
}

export class ByteLevelBpeTokenizer {
  private readonly vocab: Map<string, number>;
  private readonly merges: Map<string, number>;
  private readonly unkId: number;
  private readonly byteEncoder = new TextEncoder();
  private readonly normalizeNfc: boolean;
  private readonly added = new Map<string, { id: number; left: boolean; right: boolean }>();
  private readonly addedPattern: RegExp | null;
  private readonly rawPattern: RegExp | null;
  private readonly useRegex: boolean;
  readonly clsTokenId: number;
  readonly sepTokenId: number;
  readonly vocabSize: number;
  readonly unkTokenId: number;
  readonly addPrefixSpace: boolean;

  constructor(raw: unknown) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new Error("tokenizer.json must be a JSON object");
    }
    const obj = raw as TokenizerJsonShape;
    const model = obj.model;
    if (!model || typeof model !== "object" || Array.isArray(model)) {
      throw new Error("tokenizer.json is missing model");
    }
    if (model.type !== undefined && model.type !== "BPE") {
      throw new Error(`Unsupported tokenizer model.type ${JSON.stringify(model.type)} (expected BPE)`);
    }
    if (model.dropout || model.continuing_subword_prefix || model.end_of_word_suffix ||
        model.fuse_unk || model.byte_fallback || model.ignore_merges) {
      throw new Error("Unsupported ByteLevel BPE model options");
    }
    if (obj.normalizer && obj.normalizer.type !== "NFC") throw new Error("Expected NFC or no ByteLevel normalizer");
    if (!model.vocab || typeof model.vocab !== "object" || Array.isArray(model.vocab)) {
      throw new Error("tokenizer.json model.vocab must be an object");
    }
    const vocab = new Map<string, number>();
    const idToToken = new Map<number, string>();
    let maxId = -1;
    for (const [token, rawId] of Object.entries(model.vocab as Record<string, unknown>)) {
      const id = rawId;
      if (typeof id !== "number" || !Number.isSafeInteger(id) || id < 0) {
        throw new Error(`Invalid vocab id for token ${JSON.stringify(token)}`);
      }
      vocab.set(token, id);
      if (!idToToken.has(id)) idToToken.set(id, token);
      if (id > maxId) maxId = id;
    }
    const addedTokens = Array.isArray(obj.added_tokens) ? obj.added_tokens : [];
    const tokenIdLookup = new Map<string, number>(vocab);
    const patterns: { length: number; literal: string; raw: boolean }[] = [];
    for (const entry of addedTokens) {
      if (!entry || typeof entry !== "object") continue;
      if (typeof entry.content !== "string" || entry.content.length === 0) continue;
      const rawId = entry.id;
      if (rawId === undefined || !Number.isInteger(rawId) || rawId < 0) continue;
      tokenIdLookup.set(entry.content, rawId);
      const content = entry.normalized === false || obj.normalizer?.type !== "NFC" ? entry.content : entry.content.normalize("NFC");
      this.added.set(content, { id: rawId, left: entry.lstrip === true, right: entry.rstrip === true });
      const escaped = content.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const boundary = "[\\p{L}\\p{N}\\p{M}_]";
      const literal = entry.single_word ? `(?<!${boundary})${escaped}(?!${boundary})` : escaped;
      patterns.push({ length: content.length, literal, raw: entry.normalized === false });
      if (!idToToken.has(rawId)) idToToken.set(rawId, entry.content);
      if (rawId > maxId) maxId = rawId;
    }
    const merges = new Map<string, number>();
    const rawMerges = Array.isArray(model.merges) ? model.merges : [];
    let rank = 0;
    for (const entry of rawMerges) {
      let first: string | null = null;
      let second: string | null = null;
      if (typeof entry === "string") {
        const space = entry.indexOf(" ");
        if (space <= 0 || space === entry.length - 1) continue;
        first = entry.slice(0, space);
        second = entry.slice(space + 1);
      } else if (Array.isArray(entry) && entry.length === 2 &&
                 typeof entry[0] === "string" && typeof entry[1] === "string") {
        first = entry[0];
        second = entry[1];
      }
      if (!first || !second) continue;
      const key = mergeKey(first, second);
      if (!merges.has(key)) merges.set(key, rank);
      rank += 1;
    }
    this.vocab = vocab;
    this.merges = merges;
    this.vocabSize = maxId >= 0 ? maxId + 1 : 0;
    const cls = lookupTokenId(tokenIdLookup, CLS_CANDIDATES);
    const sep = lookupTokenId(tokenIdLookup, SEP_CANDIDATES);
    const unk = lookupTokenId(tokenIdLookup, model.unk_token ? [model.unk_token, ...UNK_CANDIDATES] : UNK_CANDIDATES);
    this.clsTokenId = cls ?? DEFAULT_CLS_TOKEN_ID;
    this.sepTokenId = sep ?? DEFAULT_SEP_TOKEN_ID;
    this.unkId = unk ?? 0;
    this.unkTokenId = this.unkId;
    this.addPrefixSpace = hasByteLevelAddPrefixSpace(obj.pre_tokenizer);
    this.normalizeNfc = obj.normalizer?.type === "NFC";
    const pattern = (raw: boolean) => {
      const literals = patterns.filter((entry) => entry.raw === raw)
        .sort((a, b) => b.length - a.length).map(({ literal }) => literal);
      return literals.length ? new RegExp(literals.join("|"), "gu") : null;
    };
    this.rawPattern = pattern(true);
    this.addedPattern = pattern(false);
    this.useRegex = (obj.pre_tokenizer as { use_regex?: boolean } | undefined)?.use_regex !== false;
  }

  get clsId(): number {
    return this.clsTokenId;
  }

  get sepId(): number {
    return this.sepTokenId;
  }

  private tokenizePreToken(
    preToken: PreToken,
  ): Pick<BpeToken, "id" | "charStart" | "charEnd">[] {
    const byteMap = bytesToUnicode();
    let symbols: ByteSymbol[] = [];
    const raw = preToken.text;
    for (let i = 0; i < raw.length;) {
      const codePoint = raw.codePointAt(i);
      if (codePoint === undefined) break;
      const cpLength = codePoint > 0xffff ? 2 : 1;
      const cpText = raw.slice(i, i + cpLength);
      const bytes = this.byteEncoder.encode(cpText);
      const charStart = preToken.charStart + i;
      const charEnd = preToken.charStart + i + cpLength;
      for (const byte of bytes) {
        symbols.push({ token: byteMap[byte], charStart, charEnd });
      }
      i += cpLength;
    }
    if (symbols.length === 0) return [];
    while (symbols.length > 1) {
      let bestRank = Number.POSITIVE_INFINITY;
      let bestPairKey: string | null = null;
      let bestFirst = "";
      let bestSecond = "";
      for (let i = 0; i < symbols.length - 1; i += 1) {
        const left = symbols[i].token;
        const right = symbols[i + 1].token;
        const key = mergeKey(left, right);
        const candidateRank = this.merges.get(key);
        if (candidateRank !== undefined && candidateRank < bestRank) {
          bestRank = candidateRank;
          bestPairKey = key;
          bestFirst = left;
          bestSecond = right;
        }
      }
      if (bestPairKey === null) break;
      const next: ByteSymbol[] = [];
      for (let i = 0; i < symbols.length;) {
        if (
          i < symbols.length - 1 &&
          symbols[i].token === bestFirst &&
          symbols[i + 1].token === bestSecond
        ) {
          next.push({
            token: symbols[i].token + symbols[i + 1].token,
            charStart: symbols[i].charStart,
            charEnd: symbols[i + 1].charEnd,
          });
          i += 2;
        } else {
          next.push(symbols[i]);
          i += 1;
        }
      }
      symbols = next;
    }
    return symbols.map(({ token, charStart, charEnd }) => ({
      id: this.vocab.get(token) ?? this.unkId, charStart, charEnd,
    }));
  }

  /** Offsets are half-open UTF-16 and UTF-8 ranges into the original source. */
  encodeWithOffsets(source: string): BpeToken[] {
    const bytesAt = new Map([[0, 0]]);
    let charIndex = 0;
    let bytes = 0;
    for (const char of source) {
      charIndex += char.length;
      bytes += this.byteEncoder.encode(char).length;
      bytesAt.set(charIndex, bytes);
    }
    const out: BpeToken[] = [];
    const emit = (id: number, charStart: number, charEnd: number) => out.push({
      id, charStart, charEnd, text: source.slice(charStart, charEnd),
      byteStart: bytesAt.get(charStart)!, byteEnd: bytesAt.get(charEnd)!,
    });
    const splitAdded = (value: string, pattern: RegExp | null,
      ordinary: (start: number, end: number) => void,
      special: (id: number, start: number, end: number) => void) => {
      let cursor = 0;
      for (const match of pattern ? value.matchAll(pattern) : []) {
        const added = this.added.get(match[0])!;
        let start = match.index;
        let end = start + match[0].length;
        if (start < cursor) continue;
        if (added.left) while (start > cursor && /\p{White_Space}/u.test(value[start - 1])) start--;
        if (added.right) while (end < value.length && /\p{White_Space}/u.test(value[end])) end++;
        ordinary(cursor, start);
        special(added.id, start, end);
        cursor = end;
      }
      ordinary(cursor, value.length);
    };
    splitAdded(source, this.rawPattern, (from, to) => {
      if (from === to) return;
      const original = source.slice(from, to);
      const normalized = this.normalizeNfc ? original.normalize("NFC") : original;
      const offsets: Array<{ start: number; end: number }> = [];
      if (normalized !== original) {
        for (const { segment, index } of new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(original)) {
          const value = segment.normalize("NFC");
          let offset = index;
          for (const char of value) {
            const same = value === segment;
            const span = same ? { start: offset, end: offset + char.length } : { start: index, end: index + segment.length };
            for (let i = 0; i < char.length; i++) offsets.push(span);
            offset += char.length;
          }
        }
      }
      const projected = (id: number, start: number, end: number) => {
        const left = offsets[start]?.start ?? start;
        const right = end === start ? left : offsets[end - 1]?.end ?? end;
        emit(id, from + left, from + right);
      };
      splitAdded(normalized, this.addedPattern, (start, end) => {
        if (start === end) return;
        const fragment = normalized.slice(start, end);
        const prefix = Number(this.addPrefixSpace && !fragment.startsWith(" "));
        const value = prefix ? " " + fragment : fragment;
        const parts = this.useRegex ? preTokenizeByteLevel(value) : [{ text: value, charStart: 0, charEnd: value.length }];
        for (const part of parts) {
          for (const token of this.tokenizePreToken(part)) {
            projected(token.id, start + Math.max(0, token.charStart - prefix), start + Math.max(0, token.charEnd - prefix));
          }
        }
      }, projected);
    }, emit);
    return out;
  }

  encode(text: string): number[] {
    return this.encodeWithOffsets(text).map((token) => token.id);
  }
}

export function createByteLevelBpeTokenizer(raw: unknown): ByteLevelBpeTokenizer {
  return new ByteLevelBpeTokenizer(raw);
}
