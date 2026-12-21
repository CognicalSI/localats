import { Unzip, UnzipInflate } from "fflate";
import type { PageExtraction, ResumeExtraction } from "./extractor-types.js";

export type { PageExtraction, ResumeExtraction } from "./extractor-types.js";

const MAX_ARCHIVE_BYTES = 25 * 1024 * 1024;
const MAX_TEXT_BYTES = 16 * 1024 * 1024;
const MAX_ENTRIES = 512;
const MAX_COMPRESSION_RATIO = 200;
const MAX_XML_DEPTH = 128;
const TEXT_PART = /^word\/(?:document|header[0-9]*|footer[0-9]*)\.xml$/;

class BoundedInflate extends UnzipInflate {
  private compressed = 0;
  private decompressed = 0;
  private started = false;

  override push(chunk: Uint8Array, final: boolean) {
    this.compressed += chunk.length;
    if (!this.started) {
      this.started = true;
      const emit = this.ondata;
      this.ondata = (error, data, finished) => {
        this.decompressed += data?.length ?? 0;
        if (finished && !error && this.decompressed > this.compressed * MAX_COMPRESSION_RATIO) {
          throw new Error("DOCX compression ratio exceeds the limit");
        }
        emit(error, data, finished);
      };
    }
    super.push(chunk, final);
  }
}

function textParts(bytes: Uint8Array, signal?: AbortSignal) {
  const parts = new Map<string, string>();
  const seen = new Set<string>();
  let entries = 0;
  let total = 0;
  const unzip = new Unzip((file) => {
    if (++entries > MAX_ENTRIES) throw new Error("DOCX archive contains too many entries");
    // Treat path spelling variants as critical collisions, without accepting
    // paths outside the canonical OPC names.
    const name = file.name.replace(/\\/g, "/").replace(/^\.\//, "").toLowerCase();
    if (!TEXT_PART.test(name)) return;
    if (seen.has(name)) throw new Error("Duplicate critical DOCX XML part");
    seen.add(name);
    if (file.name !== name) throw new Error("Invalid critical DOCX XML part name");
    const decoder = new TextDecoder("utf-8", { fatal: true });
    const chunks: string[] = [];
    let actual = 0;
    file.ondata = (error, data, final) => {
      if (error) throw error;
      actual += data.length;
      total += data.length;
      if (total > MAX_TEXT_BYTES) throw new Error("DOCX text parts exceed 16 MiB");
      chunks.push(decoder.decode(data, { stream: !final }));
      if (final) {
        if (file.originalSize !== undefined && actual !== file.originalSize) {
          throw new Error("Invalid DOCX XML part size");
        }
        parts.set(name, chunks.join(""));
      }
    };
    file.start();
  });
  unzip.register(BoundedInflate);
  for (let offset = 0; offset < bytes.length; offset += 4096) {
    signal?.throwIfAborted();
    unzip.push(bytes.subarray(offset, offset + 4096), offset + 4096 >= bytes.length);
  }
  if (parts.size !== seen.size) throw new Error("Incomplete DOCX XML part");
  return parts;
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

export function decodeXmlEntities(text: string): string {
  return String(text ?? "").replace(
    /&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g,
    (match, entity: string) => {
      if (entity in NAMED_ENTITIES) return NAMED_ENTITIES[entity];
      let codePoint: number;
      if (entity.startsWith("#x") || entity.startsWith("#X")) {
        codePoint = parseInt(entity.slice(2), 16);
      } else if (entity.startsWith("#")) {
        codePoint = parseInt(entity.slice(1), 10);
      } else {
        return match;
      }
      if (!Number.isFinite(codePoint) || codePoint < 0 || codePoint > 0x10ffff) {
        return match;
      }
      try {
        return String.fromCodePoint(codePoint);
      } catch {
        return match;
      }
    },
  );
}

interface ParsedXmlTag {
  name: string;
  localName: string;
  closing: boolean;
  selfClosing: boolean;
  attrs: Record<string, string>;
}

function parseXmlTag(raw: string): ParsedXmlTag | null {
  if (!raw.startsWith("<") || !raw.endsWith(">")) return null;
  if (raw.startsWith("<?") || raw.startsWith("<!")) return null;
  let inner = raw.slice(1, -1).trim();
  if (!inner) return null;
  const closing = inner.startsWith("/");
  if (closing) inner = inner.slice(1).trim();
  const selfClosing = inner.endsWith("/");
  if (selfClosing) inner = inner.slice(0, -1).trim();
  const nameMatch = /^([^\s/>]+)/.exec(inner);
  if (!nameMatch) return null;
  const name = nameMatch[1];
  const localName = name.includes(":") ? name.slice(name.indexOf(":") + 1) : name;
  const attrs: Record<string, string> = Object.create(null);
  const attrRe = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  const attrText = inner.slice(name.length);
  let attrMatch: RegExpExecArray | null;
  while ((attrMatch = attrRe.exec(attrText)) !== null) {
    const key = attrMatch[1];
    attrs[key] = decodeXmlEntities(attrMatch[2] ?? attrMatch[3] ?? "");
  }
  return { name, localName, closing, selfClosing, attrs };
}

function getAttr(attrs: Record<string, string>, localName: string): string | undefined {
  if (localName in attrs) return attrs[localName];
  const suffix = `:${localName}`;
  for (const [key, value] of Object.entries(attrs)) {
    if (key === localName || key.endsWith(suffix)) return value;
  }
  return undefined;
}

function normalizeParagraphText(text: string): string {
  return text
    .replace(/\u00A0/g, " ")
    .replace(/\u2011/g, "-")
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .join("\n");
}

function* xmlTokens(xml: string): IterableIterator<string> {
  let index = 0;
  while (index < xml.length) {
    if (xml[index] === "<") {
      const terminator = xml.startsWith("<!--", index) ? "-->" : xml.startsWith("<?", index) ? "?>" : undefined;
      if (terminator) {
        const end = xml.indexOf(terminator, index + (terminator === "-->" ? 4 : 2));
        if (end === -1) throw new Error("Unterminated DOCX XML markup");
        index = end + terminator.length;
        continue;
      }
      if (xml.startsWith("<!", index)) throw new Error("Unsupported declaration in DOCX XML");
      let cursor = index + 1;
      let quote = "";
      while (cursor < xml.length) {
        const char = xml[cursor];
        if (quote) {
          if (char === quote) quote = "";
        } else if (char === "\"" || char === "'") {
          quote = char;
        } else if (char === ">") {
          cursor += 1;
          break;
        }
        cursor += 1;
      }
      if (xml[cursor - 1] !== ">" || quote) throw new Error("Unterminated DOCX XML tag");
      yield xml.slice(index, cursor);
      index = cursor;
    } else {
      const next = xml.indexOf("<", index);
      const end = next === -1 ? xml.length : next;
      yield xml.slice(index, end);
      index = end;
    }
  }
}

interface WordXmlExtraction {
  lines: string[];
  hiddenTexts: string[];
  hiddenItems: number;
}

function colorIsNearWhite(value: string | undefined): boolean {
  if (!value) return false;
  const match = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value.trim());
  if (!match) return false;
  const digits = match[1];
  const parts = digits.length === 3
    ? [...digits].map((char) => parseInt(char + char, 16))
    : [0, 2, 4].map((index) => parseInt(digits.slice(index, index + 2), 16));
  return parts.every((part) => part >= 245);
}

function extractWordXmlLines(xml: string): WordXmlExtraction {
  const lines: string[] = [];
  const hiddenTexts: string[] = [];
  let hiddenItems = 0;
  let currentParagraph = "";
  let paragraphIsBullet = false;
  let inText = false;
  const cellStack: string[][] = [];
  const tableStack: { currentRow: string[] }[] = [];
  const skipStack: string[] = [];
  const elementStack: string[] = [];
  let runHidden = false;
  let runWhite = false;
  let runTiny = false;
  let hiddenRunText = "";

  const appendLines = (emitted: string[]) => {
    if (!emitted.length) return;
    if (cellStack.length) cellStack[cellStack.length - 1].push(...emitted);
    else lines.push(...emitted);
  };
  const finishHiddenRun = () => {
    const text = hiddenRunText.trim();
    if (text.length > 0) {
      hiddenTexts.push(text);
      hiddenItems += 1;
    }
    hiddenRunText = "";
  };

  for (const token of xmlTokens(xml)) {
    if (!token.startsWith("<")) {
      if (skipStack.length) continue;
      if (inText) {
        const decoded = decodeXmlEntities(token);
        if (runHidden || runWhite || runTiny) hiddenRunText += decoded;
        else currentParagraph += decoded;
      }
      continue;
    }
    const tag = parseXmlTag(token);
    if (!tag) throw new Error("Invalid DOCX XML tag");
    if (tag.closing) {
      if (elementStack.pop() !== tag.name) throw new Error("Unbalanced DOCX XML tag");
    } else if (!tag.selfClosing) {
      elementStack.push(tag.name);
      if (elementStack.length > MAX_XML_DEPTH) throw new Error("DOCX XML exceeds its depth limit");
    }
    if (skipStack.length) {
      if (tag.closing && tag.localName === skipStack[skipStack.length - 1]) skipStack.pop();
      else if (!tag.closing && !tag.selfClosing && (tag.localName === "Fallback" || tag.localName === "del")) {
        skipStack.push(tag.localName);
      }
      continue;
    }
    if (!tag.closing && !tag.selfClosing && (tag.localName === "Fallback" || tag.localName === "del")) {
      skipStack.push(tag.localName);
      inText = false;
      continue;
    }
    if (!tag.closing) {
      if (tag.localName === "vanish") {
        const value = getAttr(tag.attrs, "val");
        if (value === undefined || !/^(?:0|false|off)$/i.test(value)) runHidden = true;
      } else if (tag.localName === "color") {
        if (colorIsNearWhite(getAttr(tag.attrs, "val"))) runWhite = true;
      } else if (tag.localName === "sz" || tag.localName === "szCs") {
        const value = Number(getAttr(tag.attrs, "val"));
        if (Number.isFinite(value) && value > 0 && value <= 4) runTiny = true;
      }
    }
    if (tag.selfClosing) {
      if (tag.localName === "pStyle" && /list|bullet/i.test(getAttr(tag.attrs, "val") ?? "")) paragraphIsBullet = true;
      if (tag.localName === "tab") currentParagraph += " ";
      else if (tag.localName === "br" || tag.localName === "cr") currentParagraph += "\n";
      continue;
    }
    if (!tag.closing) {
      switch (tag.localName) {
        case "r":
          runHidden = false;
          runWhite = false;
          runTiny = false;
          hiddenRunText = "";
          break;
        case "t":
          inText = true;
          break;
        case "tab":
          currentParagraph += " ";
          break;
        case "br":
        case "cr":
          currentParagraph += "\n";
          break;
        case "numPr":
          paragraphIsBullet = true;
          break;
        case "pStyle": {
          const style = getAttr(tag.attrs, "val") ?? "";
          if (/list|bullet/i.test(style)) paragraphIsBullet = true;
          break;
        }
        case "tbl":
          tableStack.push({ currentRow: [] });
          break;
        case "tr":
          if (tableStack.length) tableStack[tableStack.length - 1].currentRow = [];
          break;
        case "tc":
          if (tableStack.length) cellStack.push([]);
          break;
        case "p":
          currentParagraph = "";
          paragraphIsBullet = false;
          inText = false;
          break;
        default:
          break;
      }
      continue;
    }

    switch (tag.localName) {
      case "r":
        inText = false;
        finishHiddenRun();
        runHidden = false;
        runWhite = false;
        runTiny = false;
        break;
      case "t":
        inText = false;
        break;
      case "p": {
        const normalized = normalizeParagraphText(currentParagraph);
        const paragraphLines = normalized
          .split("\n")
          .map((line) => line.replace(/[ \t]+/g, " ").trim())
          .filter((line) => line.length > 0);
        if (paragraphLines.length > 0) {
          const emitted = paragraphLines.map((line, idx) =>
            paragraphIsBullet && idx === 0 ? `• ${line}` : line,
          );
          appendLines(emitted);
        }
        currentParagraph = "";
        paragraphIsBullet = false;
        inText = false;
        break;
      }
      case "tc": {
        if (tableStack.length && cellStack.length) {
          const cellParagraphs = cellStack.pop()!;
          const cellText = normalizeParagraphText(cellParagraphs.join("\n")).trim();
          if (cellText.length > 0) tableStack[tableStack.length - 1].currentRow.push(cellText);
        }
        break;
      }
      case "tr": {
        if (tableStack.length) {
          const frame = tableStack[tableStack.length - 1];
          const cells = frame.currentRow.map((cell) => cell.split("\n").map((line) => line.trim()).filter(Boolean));
          const rowCount = Math.max(0, ...cells.map((cellLines) => cellLines.length));
          const rowLines: string[] = [];
          for (let row = 0; row < rowCount; row++) {
            const parts = cells.map((cellLines) => cellLines[row]).filter((part): part is string => Boolean(part));
            if (parts.length) rowLines.push(parts.join(" | ").replace(/[ \t]+/g, " ").trim());
          }
          appendLines(rowLines);
          frame.currentRow = [];
        }
        break;
      }
      case "tbl": {
        if (tableStack.length) tableStack.pop();
        break;
      }
      default:
        break;
    }
  }
  if (elementStack.length) throw new Error("Unbalanced DOCX XML tag");
  if (currentParagraph.trim().length > 0) {
    const text = normalizeParagraphText(currentParagraph).replace(/\s+/g, " ").trim();
    const line = paragraphIsBullet ? `• ${text}` : text;
    appendLines([line]);
  }
  finishHiddenRun();
  return { lines, hiddenTexts, hiddenItems };
}

export function extractDocxResume(bytes: Uint8Array, signal?: AbortSignal): ResumeExtraction {
  if (!(bytes instanceof Uint8Array)) throw new TypeError("extractDocxResume expects Uint8Array DOCX bytes");
  if (bytes.byteLength > MAX_ARCHIVE_BYTES) throw new Error("DOCX exceeds the 25 MiB input limit");
  const files = textParts(bytes, signal);
  const bodyXml = files.get("word/document.xml");
  if (!bodyXml) throw new Error("Invalid DOCX: missing word/document.xml");
  const headerNames = [...files.keys()].filter((name) => /^word\/header\d*\.xml$/.test(name)).sort();
  const headerLines: string[] = [];
  const hiddenTexts: string[] = [];
  let hiddenItems = 0;
  for (const name of headerNames) {
    const extracted = extractWordXmlLines(files.get(name)!);
    headerLines.push(...extracted.lines);
    hiddenTexts.push(...extracted.hiddenTexts);
    hiddenItems += extracted.hiddenItems;
  }
  const body = extractWordXmlLines(bodyXml);
  hiddenTexts.push(...body.hiddenTexts);
  hiddenItems += body.hiddenItems;
  const footerLines: string[] = [];
  for (const name of [...files.keys()].filter((name) => /^word\/footer\d*\.xml$/.test(name)).sort()) {
    const extracted = extractWordXmlLines(files.get(name)!);
    footerLines.push(...extracted.lines);
    hiddenTexts.push(...extracted.hiddenTexts);
    hiddenItems += extracted.hiddenItems;
  }
  const lines = [...headerLines, ...body.lines, ...footerLines]
    .map((line) => line.replace(/\u2011/g, "-").replace(/[ \t]+/g, " ").trim())
    .filter((line) => line.length > 0);
  const text = lines.join("\n");
  const charCount = text.replace(/\s+/g, "").length;
  const hiddenText = hiddenTexts.join(" ");
  const hiddenChars = hiddenText.replace(/\s+/g, "").length;
  const warnings = hiddenItems > 0
    ? [`Suspicious hidden/tiny text excluded from DOCX (${hiddenItems} item(s), ${hiddenChars} chars; ` +
        `invisible run, white color, or tiny font); flagged for jd-copy-guard.`]
    : [];
  const pageExtraction: PageExtraction = {
    pageNumber: 1,
    text,
    lines,
    charCount,
    columns: 1,
    layout: "single-column",
    warnings,
    suspiciousHiddenItems: hiddenItems,
    suspiciousHiddenTextChars: hiddenChars,
    suspiciousHiddenText: hiddenText,
    itemCount: lines.length,
    visibleItemCount: lines.length,
  };
  return {
    sourceFormat: "docx",
    text,
    lines,
    pages: [text],
    pageCount: 1,
    lineCount: lines.length,
    extractedChars: charCount,
    isScanned: false,
    warnings,
    suspiciousHiddenTextChars: hiddenChars,
    suspiciousHiddenItems: hiddenItems,
    suspiciousHiddenText: hiddenText,
    removedHeaderFooterLines: [],
    pageExtractions: [pageExtraction],
  };
}
