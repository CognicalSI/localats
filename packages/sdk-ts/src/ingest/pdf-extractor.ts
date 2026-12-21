import { normalizeText } from "./normalize.js";
import type {
  PageExtraction,
  PageLayout,
  PdfTextItem,
  ResumeExtraction,
} from "./extractor-types.js";

export type {
  PageExtraction,
  PageLayout,
  PdfTextItem,
  ResumeExtraction,
} from "./extractor-types.js";

export const SCANNED_CHAR_THRESHOLD = 50;
const MAX_INPUT_BYTES = 25 * 1024 * 1024;
const MAX_PAGES = 100;
const MAX_PAGE_ITEMS = 5_000;
const MAX_DOCUMENT_ITEMS = 50_000;
const MAX_PAGE_OPERATORS = 100_000;
const MAX_DOCUMENT_OPERATORS = 500_000;
const MAX_CHARACTERS = 200_000;
const SUSPICIOUS_FONT_SIZE_MAX = 2.0;
const OFF_PAGE_EPSILON = 0.5;
interface NormalizedPdfItem {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
  fontSize: number;
  hidden?: boolean;
}

interface TableGridDetection {
  columns: number;
}

interface ColumnSplit {
  splitX: number;
  left: NormalizedPdfItem[];
  right: NormalizedPdfItem[];
  cross: NormalizedPdfItem[];
}

export function normalizePdfText(text: string): string {
  return normalizeText(text).replace(/\s+/g, " ").trim();
}

type PdfJs = typeof import("pdfjs-dist");
type OperatorList = { fnArray: number[]; argsArray: unknown[][] };
type Glyph = { unicode?: string };
// Compare the operator text stream against the extraction stream before using
// paint state as evidence. A mismatch leaves geometric screening in place.
function paintedText(ops: OperatorList, codes: PdfJs["OPS"], budget: { chars: number; items: number }) {
  let whiteFill = false;
  let whiteStroke = false;
  let mode = 0;
  const stack: [boolean, boolean, number][] = [];
  let text = "";
  const hidden: boolean[] = [];
  for (const [index, op] of ops.fnArray.entries()) {
    const args = ops.argsArray[index] ?? [];
    if (op === codes.save) stack.push([whiteFill, whiteStroke, mode]);
    if (op === codes.restore) [whiteFill, whiteStroke, mode] = stack.pop() ?? [false, false, 0];
    if (op === codes.setFillRGBColor) whiteFill = isWhite(args);
    if (op === codes.setStrokeRGBColor) whiteStroke = isWhite(args);
    if (op === codes.setFillGray) whiteFill = isWhite(args);
    if (op === codes.setStrokeGray) whiteStroke = isWhite(args);
    if (op === codes.setFillCMYKColor) whiteFill = isWhite(args);
    if (op === codes.setStrokeCMYKColor) whiteStroke = isWhite(args);
    if (op === codes.setFillColorN) whiteFill = isWhite(args);
    if (op === codes.setStrokeColorN) whiteStroke = isWhite(args);
    if (op === codes.setTextRenderingMode) mode = Number(args[0]);
    if (op !== codes.showText || !Array.isArray(args[0])) continue;
    const invisible = mode === 3 || mode === 7 || (mode % 4 === 0 ? whiteFill :
      mode % 4 === 1 ? whiteStroke : whiteFill && whiteStroke);
    for (const glyph of args[0] as (Glyph | number)[]) {
      if (++budget.items > MAX_DOCUMENT_OPERATORS) throw new Error("PDF paint item limit exceeded");
      if (!glyph || typeof glyph === "number") continue;
      const source = glyph.unicode ?? "";
      budget.chars += source.length;
      if (budget.chars > MAX_CHARACTERS) throw new Error("PDF paint character limit exceeded");
      const value = normalizePdfText(source).replace(/\s/g, "");
      text += value;
      for (let i = 0; i < value.length; i++) hidden.push(invisible);
    }
  }
  return { text, hidden };
}

function nearWhiteComponent(value: number, scaledOne: boolean): boolean {
  if (!Number.isFinite(value)) return false;
  // #F5F5F5 is 245/255. Accept small encoding quantization (e.g. 0.96).
  return scaledOne ? value >= 245 / 255 - 0.002 : value >= 244;
}

function isWhite(args: unknown[]): boolean {
  const first = args[0];
  if (typeof first === "string") {
    const match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(first.trim());
    if (!match) return /^white$/i.test(first.trim());
    const digits = match[1];
    const parts = digits.length === 3
      ? [...digits].map((char) => parseInt(char + char, 16))
      : [0, 2, 4].map((index) => parseInt(digits.slice(index, index + 2), 16));
    return parts.every((part) => part >= 245);
  }
  const values = args.flatMap((value) => Array.isArray(value) ? value : [value]).filter((value): value is number =>
    typeof value === "number" && Number.isFinite(value));
  if (values.length === 1) return values[0] <= 1 ? nearWhiteComponent(values[0], true) : nearWhiteComponent(values[0], false);
  if (values.length === 3) {
    const scaledOne = values.every((value) => value >= 0 && value <= 1);
    return values.every((value) => nearWhiteComponent(value, scaledOne));
  }
  if (values.length === 4) return values.every((value) => value <= 0.06);
  return false;
}

function splitHiddenRuns(normalized: string, hidden: boolean[]): { visible: string; hidden: string } {
  let visible = "";
  let hiddenText = "";
  let compactIndex = 0;
  for (const char of normalized) {
    if (/\s/.test(char)) {
      if (hiddenText && compactIndex < hidden.length && hidden[compactIndex]) hiddenText += char;
      else visible += char;
      continue;
    }
    const flag = hidden[compactIndex] ?? false;
    if (flag) hiddenText += char;
    else visible += char;
    compactIndex += 1;
  }
  return { visible: visible.replace(/\s+/g, " ").trim(), hidden: hiddenText.replace(/\s+/g, " ").trim() };
}

function isSuspiciousHidden(item: NormalizedPdfItem, pageWidth: number, pageHeight: number): boolean {
  if (item.hidden || !Number.isFinite(item.fontSize) || item.fontSize <= SUSPICIOUS_FONT_SIZE_MAX) {
    return true;
  }
  if (
    item.x < -OFF_PAGE_EPSILON ||
    item.y < -OFF_PAGE_EPSILON ||
    item.x > pageWidth + OFF_PAGE_EPSILON ||
    item.y > pageHeight + OFF_PAGE_EPSILON
  ) {
    return true;
  }
  return false;
}

function nonWhitespaceCount(text: string): number {
  return text.replace(/\s+/g, "").length;
}

function medianFontSize(items: readonly NormalizedPdfItem[]): number {
  if (items.length === 0) return 11;
  const sizes = items.map((item) => item.fontSize).sort((a, b) => a - b);
  return sizes[Math.floor(sizes.length / 2)] || 11;
}

function yTolerance(items: readonly NormalizedPdfItem[]): number {
  const median = medianFontSize(items);
  return Math.max(2.2, Math.min(6, median * 0.35));
}

function groupItemsIntoLines(
  items: readonly NormalizedPdfItem[],
  tolerance: number,
): NormalizedPdfItem[][] {
  const sorted = [...items].sort((a, b) => b.y - a.y || a.x - b.x);
  const lines: Array<{
    baseline: number;
    ySum: number;
    count: number;
    items: NormalizedPdfItem[];
  }> = [];
  for (const item of sorted) {
    let matched: (typeof lines)[number] | null = null;
    for (const line of lines) {
      if (Math.abs(line.ySum / line.count - item.y) <= tolerance) {
        matched = line;
        break;
      }
    }
    if (matched) {
      matched.items.push(item);
      matched.ySum += item.y;
      matched.count += 1;
    } else {
      lines.push({ baseline: item.y, ySum: item.y, count: 1, items: [item] });
    }
  }
  lines.sort((a, b) => b.ySum / b.count - a.ySum / a.count);
  for (const line of lines) {
    line.items.sort((a, b) => a.x - b.x || b.y - a.y);
  }
  return lines.map((line) => line.items);
}

function joinLineItems(items: readonly NormalizedPdfItem[]): string {
  let result = "";
  let previous: NormalizedPdfItem | null = null;
  for (const item of items) {
    if (!item.text) continue;
    if (!result) {
      result = item.text;
      previous = item;
      continue;
    }
    if (previous) {
      const gap = item.x - (previous.x + previous.width);
      const baseFont = Math.min(
        previous.fontSize > 0 ? previous.fontSize : 10,
        item.fontSize > 0 ? item.fontSize : 10,
      );
      const needsSpace = gap > Math.max(0.8, baseFont * 0.15);
      if (needsSpace && !/\s$/.test(result) && !/^\s/.test(item.text)) {
        result += " ";
      }
    }
    result += item.text;
    previous = item;
  }
  return result.replace(/\s+/g, " ").trim();
}

function joinHyphenatedLines(lines: readonly string[]): string[] {
  const out: string[] = [];
  let index = 0;
  while (index < lines.length) {
    let current = lines[index].trim();
    while (index + 1 < lines.length && /[A-Za-z0-9]-$/.test(current)) {
      const next = lines[index + 1].trim();
      if (!next) break;
      if (/^[a-z]/.test(next)) {
        current = current.slice(0, -1) + next;
        index += 1;
      } else if (/^[A-Z0-9]/.test(next)) {
        // Preserve real hyphenated terms wrapped by the PDF layout (CI-CD, 2020-2024).
        current = current + next;
        index += 1;
      } else {
        break;
      }
    }
    if (current) out.push(current);
    index += 1;
  }
  return out;
}

function buildLineBlock(items: readonly NormalizedPdfItem[], tolerance: number): string[] {
  const rawLines = groupItemsIntoLines(items, tolerance)
    .map((lineItems) => joinLineItems(lineItems))
    .filter((line) => line.length > 0);
  return joinHyphenatedLines(rawLines);
}

function clusterItemsByX(items: readonly NormalizedPdfItem[], pageWidth: number): NormalizedPdfItem[][] {
  const sorted = [...items].sort((a, b) => a.x - b.x || b.y - a.y);
  const gap = Math.max(24, pageWidth * 0.06);
  const clusters: NormalizedPdfItem[][] = [];
  for (const item of sorted) {
    const last = clusters[clusters.length - 1];
    if (!last || item.x - last[last.length - 1].x > gap) {
      clusters.push([item]);
    } else {
      last.push(item);
    }
  }
  return clusters;
}

function detectTableGrid(
  items: readonly NormalizedPdfItem[],
  pageWidth: number,
  tolerance: number,
): TableGridDetection | null {
  const allClusters = clusterItemsByX(items, pageWidth);
  const clusters = allClusters.filter((cluster) => cluster.length >= 2);
  if (clusters.length < 2) return null;
  const clusterOf = new Map<NormalizedPdfItem, number>();
  clusters.forEach((cluster, idx) => {
    for (const item of cluster) clusterOf.set(item, idx);
  });
  const lines = groupItemsIntoLines(items, tolerance);
  let multiColumnRows = 0;
  for (const line of lines) {
    const indices = new Set<number>();
    for (const item of line) {
      const idx = clusterOf.get(item);
      if (idx !== undefined) indices.add(idx);
    }
    if (indices.size >= Math.min(3, clusters.length)) multiColumnRows += 1;
  }
  if (multiColumnRows < 2) return null;
  if (clusters.length === 2) {
    // Aligned role/date pairs form table rows. Staggered sidebar entries
    // still belong to independent columns.
    const [left, right] = clusters;
    const aligned = Math.abs(multiColumnRows / Math.max(left.length, right.length) - 1) < 0.1;
    const dates = right.filter(({ text }) => /\b(?:19|20)[0-9]{2}\b/.test(text));
    if (!aligned || dates.length < 2) return null;
  }
  return { columns: clusters.length };
}

function detectTwoColumnSplit(
  items: readonly NormalizedPdfItem[],
  pageWidth: number,
  tolerance: number,
): ColumnSplit | null {
  if (items.length < 4) return null;
  const startX = Math.floor(pageWidth * 0.2);
  const endX = Math.ceil(pageWidth * 0.8);
  const step = Math.max(1, Math.round(pageWidth / 300));
  const maxCrossAllowed = Math.max(2, Math.floor(items.length * 0.15));
  const minSideCount = Math.max(2, items.length * 0.15);
  let best: { split: ColumnSplit; score: number } | null = null;

  for (let splitX = startX; splitX <= endX; splitX += step) {
    const left: NormalizedPdfItem[] = [];
    const right: NormalizedPdfItem[] = [];
    const cross: NormalizedPdfItem[] = [];
    for (const item of items) {
      if (item.x + item.width <= splitX) {
        left.push(item);
      } else if (item.x >= splitX) {
        right.push(item);
      } else {
        cross.push(item);
      }
    }
    if (left.length < minSideCount || right.length < minSideCount) continue;
    if (cross.length > maxCrossAllowed) continue;
    const leftMinY = Math.min(...left.map((item) => item.y));
    const leftMaxY = Math.max(...left.map((item) => item.y));
    const rightMinY = Math.min(...right.map((item) => item.y));
    const rightMaxY = Math.max(...right.map((item) => item.y));
    const overlap = Math.min(leftMaxY, rightMaxY) - Math.max(leftMinY, rightMinY);
    if (overlap < tolerance * 2) continue;
    const maxLeftX1 = Math.max(...left.map((item) => item.x + item.width));
    const minRightX = Math.min(...right.map((item) => item.x));
    const margin = Math.min(splitX - maxLeftX1, minRightX - splitX);
    if (margin < 0) continue;
    const score = cross.length * 1000 - margin;
    if (!best || score < best.score) {
      best = {
        split: { splitX, left, right, cross },
        score,
      };
    }
  }
  return best ? best.split : null;
}

export function reconstructPageText(
  items: PdfTextItem[],
  pageWidth: number,
  pageHeight: number = 792,
  options: { pageNumber?: number } = {},
): PageExtraction {
  const width = Number.isFinite(pageWidth) && pageWidth > 0 ? pageWidth : 612;
  const height = Number.isFinite(pageHeight) && pageHeight > 0 ? pageHeight : 792;
  const pageNumber = options.pageNumber ?? 1;
  const visible: NormalizedPdfItem[] = [];
  const hiddenTexts: string[] = [];
  let hiddenItems = 0;
  let totalItems = 0;

  for (const raw of items ?? []) {
    const text = normalizePdfText(raw?.text ?? "");
    if (!text) continue;
    totalItems += 1;
    const fontSizeRaw = Number(raw.fontSize);
    const fontSize = Number.isFinite(fontSizeRaw)
      ? fontSizeRaw
      : Math.max(0, Number(raw.height) || 10);
    const normalized: NormalizedPdfItem = {
      text,
      x: Number(raw.x) || 0,
      y: Number(raw.y) || 0,
      width: Math.max(0, Number(raw.width) || 0),
      height: Math.max(0, Number(raw.height) || fontSize || 0),
      fontSize,
      hidden: raw.hidden,
    };
    if (isSuspiciousHidden(normalized, width, height)) {
      hiddenItems += 1;
      hiddenTexts.push(normalized.text);
    } else {
      visible.push(normalized);
    }
  }

  const hiddenText = hiddenTexts.join(" ");
  const hiddenChars = nonWhitespaceCount(hiddenText);
  const warnings: string[] = [];
  if (hiddenItems > 0) {
    warnings.push(
      `Suspicious hidden/tiny text excluded on page ${pageNumber} (${hiddenItems} item(s), ` +
        `${hiddenChars} chars; invisible paint, tiny font, or off-page coordinates); flagged for jd-copy-guard.`,
    );
  }

  let lines: string[] = [];
  let columns = 1;
  let layout: PageLayout = "single-column";
  if (visible.length > 0) {
    const tolerance = yTolerance(visible);
    const table = detectTableGrid(visible, width, tolerance);
    if (table) {
      layout = "table-grid";
      columns = table.columns;
      lines = buildLineBlock(visible, tolerance);
    } else {
      // A full-width top header/summary band should not make two-column
      // detection look like too many cross-column items.
      const headerItems: NormalizedPdfItem[] = [];
      for (const lineItems of groupItemsIntoLines(visible, tolerance)) {
        if (!lineItems.length) continue;
        const minX = Math.min(...lineItems.map((item) => item.x));
        const maxX = Math.max(...lineItems.map((item) => item.x + item.width));
        const span = maxX - minX;
        const crossesCentre = lineItems.some((item) => item.x < width * 0.5 && item.x + item.width > width * 0.5);
        if (span >= width * 0.55 || (lineItems.length === 1 && crossesCentre && span >= width * 0.45)) {
          headerItems.push(...lineItems);
        } else {
          break;
        }
      }
      const bodyItems = headerItems.length ? visible.filter((item) => !headerItems.includes(item)) : visible;
      const split = detectTwoColumnSplit(bodyItems, width, tolerance);
      if (split) {
        layout = "two-column";
        columns = 2;
        const columnItems = [...split.left, ...split.right];
        const colMinY = Math.min(...columnItems.map((item) => item.y));
        const colMaxY = Math.max(...columnItems.map((item) => item.y));
        const topCross: NormalizedPdfItem[] = [...headerItems];
        const bottomCross: NormalizedPdfItem[] = [];
        const midCross: NormalizedPdfItem[] = [];
        for (const item of split.cross) {
          if (item.y > colMaxY + tolerance * 0.5) topCross.push(item);
          else if (item.y < colMinY - tolerance * 0.5) bottomCross.push(item);
          else midCross.push(item);
        }
        lines = [
          ...buildLineBlock(topCross, tolerance),
          ...buildLineBlock(split.left, tolerance),
          ...buildLineBlock(split.right, tolerance),
          ...buildLineBlock(midCross, tolerance),
          ...buildLineBlock(bottomCross, tolerance),
        ];
      } else {
        lines = buildLineBlock(visible, tolerance);
      }
    }
  }

  const text = lines.join("\n");
  return {
    pageNumber,
    text,
    lines,
    charCount: nonWhitespaceCount(text),
    columns,
    layout,
    warnings,
    suspiciousHiddenItems: hiddenItems,
    suspiciousHiddenTextChars: hiddenChars,
    suspiciousHiddenText: hiddenText,
    itemCount: totalItems,
    visibleItemCount: visible.length,
  };
}

function stripRepeatedHeaderFooter(pages: PageExtraction[]): {
  pages: PageExtraction[];
  removed: string[];
} {
  const pageNumber = /^(?:page\s+[0-9]+(?:\s*(?:of|\/)\s*[0-9]+)?|[0-9]+\s*\/\s*[0-9]+)$/i;
  const removed = new Set<string>();
  const withoutNumbers = pages.map(({ lines }) => lines.filter((line) => {
    if (!pageNumber.test(line.trim())) return true;
    removed.add(line);
    return false;
  }));
  let repeatedHeader: string | undefined;
  let repeatedFooter: string | undefined;
  if (withoutNumbers.length > 1) {
    const laterHeaders = withoutNumbers.slice(1).map((lines) => lines[0]);
    if (laterHeaders[0] && laterHeaders.every((line) => line === laterHeaders[0]) &&
        (withoutNumbers.length >= 3 || withoutNumbers[0]?.[0] === laterHeaders[0])) {
      repeatedHeader = laterHeaders[0];
    }
    const laterFooters = withoutNumbers.slice(1).map((lines) => lines.at(-1));
    if (laterFooters[0] && laterFooters[0] !== repeatedHeader &&
        laterFooters.every((line) => line === laterFooters[0]) &&
        (withoutNumbers.length >= 3 || withoutNumbers[0]?.at(-1) === laterFooters[0])) {
      repeatedFooter = laterFooters[0];
    }
  }
  const filtered = pages.map((page, index) => {
    const lines = withoutNumbers[index];
    if (repeatedHeader && index > 0 && lines[0] === repeatedHeader) removed.add(lines.shift()!);
    if (repeatedFooter && index > 0 && lines.at(-1) === repeatedFooter) removed.add(lines.pop()!);
    const text = lines.join("\n");
    return { ...page, lines, text, charCount: nonWhitespaceCount(text) };
  });
  return { pages: filtered, removed: [...removed] };
}

interface RawPdfTextItem {
  str?: unknown;
  transform?: number[];
  width?: number;
  height?: number;
}

export async function extractPdfResume(bytes: Uint8Array, options: { workerUrl?: string; signal?: AbortSignal } = {}): Promise<ResumeExtraction> {
  if (!(bytes instanceof Uint8Array)) {
    throw new TypeError("extractPdfResume expects Uint8Array PDF bytes");
  }
  if (bytes.byteLength > MAX_INPUT_BYTES) throw new Error("PDF exceeds the 25 MiB input limit");
  options.signal?.throwIfAborted();
  const pdfjsLib = await import("pdfjs-dist/legacy/build/pdf.mjs") as PdfJs;
  if (options.workerUrl) pdfjsLib.GlobalWorkerOptions.workerSrc = options.workerUrl;
  else if (typeof WorkerGlobalScope !== "undefined" || typeof document !== "undefined") {
      // The local module enables PDF.js's fake worker. Browser SDK audits run
      // in a dedicated SDK worker, so parsing still happens off the UI thread.
      const globals = globalThis as typeof globalThis & { pdfjsWorker?: unknown };
      globals.pdfjsWorker ??= await import("pdfjs-dist/legacy/build/pdf.worker.min.mjs");
  }
  const loadingTask = pdfjsLib.getDocument({
    data: new Uint8Array(bytes),
    useWorkerFetch: false,
    disableFontFace: true,
    useSystemFonts: false,
    useWasm: false,
    verbosity: 0,
  });
  const rawPages: PageExtraction[] = [];
  let operators = 0;
  let totalItems = 0;
  let characters = 0;
  const paintBudget = { chars: 0, items: 0 };
  let pageCount = 0;
  try {
    const pdf = await loadingTask.promise;
    pageCount = pdf.numPages;
    if (pageCount > MAX_PAGES) throw new Error("PDF page limit exceeded");
    for (let pageNumber = 1; pageNumber <= pageCount; pageNumber += 1) {
      options.signal?.throwIfAborted();
      const page = await pdf.getPage(pageNumber);
      try {
        const viewport = page.getViewport({ scale: 1 });
        const viewportWidth = Math.abs(viewport.width);
        const viewportHeight = Math.abs(viewport.height);
        const rawItems: RawPdfTextItem[] = [];
        const textStream = page.streamTextContent().getReader();
        try {
          for (;;) {
            options.signal?.throwIfAborted();
            const { value, done } = await textStream.read();
            if (done) break;
            const chunk = value.items as RawPdfTextItem[];
            totalItems += chunk.length;
            if (rawItems.length + chunk.length > MAX_PAGE_ITEMS || totalItems > MAX_DOCUMENT_ITEMS) {
              throw new Error("PDF text item limit exceeded");
            }
            for (const item of chunk) {
              if (typeof item.str === "string") characters += item.str.length;
              if (characters > MAX_CHARACTERS) throw new Error("PDF character limit exceeded");
              rawItems.push(item);
            }
          }
        } finally {
          await textStream.cancel().catch(() => undefined);
        }
        options.signal?.throwIfAborted();
        const operations = await page.getOperatorList();
        operators += operations.fnArray.length;
        if (operations.fnArray.length > MAX_PAGE_OPERATORS || operators > MAX_DOCUMENT_OPERATORS) {
          throw new Error("PDF operator limit exceeded");
        }
        const items: PdfTextItem[] = [];
        const paint = paintedText(operations, pdfjsLib.OPS, paintBudget);
        let paintOffset = 0;
        for (const raw of rawItems) {
          if (typeof raw.str !== "string") continue;
          const transform = Array.isArray(raw.transform) && raw.transform.length >= 6
            ? raw.transform : [1, 0, 0, 1, 0, 0];
          const scaleX = Number(transform[0]) || 0;
          const scaleY = Number(transform[1]) || 0;
          const fontSize = Math.hypot(scaleX, scaleY) || Math.abs(Number(raw.height) || 0);
          const transformed = pdfjsLib.Util && typeof pdfjsLib.Util.transform === "function"
            ? pdfjsLib.Util.transform(viewport.transform, transform)
            : transform;
          const viewX = Number(transformed[4]) || 0;
          const viewY = Number(transformed[5]) || 0;
          const x = viewX;
          const y = viewportHeight - viewY;
          const compact = normalizePdfText(raw.str).replace(/\s/g, "");
          const aligned = Boolean(compact) && paint.text.startsWith(compact, paintOffset);
          const mask = aligned ? paint.hidden.slice(paintOffset, paintOffset + compact.length) : [];
          const allHidden = aligned && mask.length === compact.length && mask.every(Boolean);
          const anyHidden = aligned && mask.some(Boolean);
          paintOffset += compact.length;
          const base = {
            text: raw.str,
            x, y,
            width: Number(raw.width) || 0,
            height: Number(raw.height) || fontSize,
            fontSize,
          };
          if (anyHidden && !allHidden) {
            const normalized = normalizePdfText(raw.str);
            const split = splitHiddenRuns(normalized, mask);
            if (split.visible) items.push({ ...base, text: split.visible, hidden: false });
            if (split.hidden) items.push({ ...base, text: split.hidden, hidden: true });
          } else {
            items.push({ ...base, hidden: allHidden });
          }
        }
        const reconstructed = reconstructPageText(items, viewportWidth, viewportHeight, { pageNumber });
        if (reconstructed.charCount < SCANNED_CHAR_THRESHOLD) {
          reconstructed.warnings.push(
            `Scanned or image-only page ${pageNumber} detected: only ${reconstructed.charCount} text characters extracted; ` +
              `OCR or a text-based PDF is required for this page.`,
          );
        }
        rawPages.push(reconstructed);
      } finally {
        try {
          page.cleanup();
        } catch {
          // cleanup is best-effort
        }
      }
    }
  } finally {
    try {
      await loadingTask.destroy();
    } catch {
      // worker destruction is best-effort
    }
  }

  const { pages, removed } = stripRepeatedHeaderFooter(rawPages);
  const extractedChars = pages.reduce((sum, page) => sum + page.charCount, 0);
  const hiddenChars = pages.reduce((sum, page) => sum + page.suspiciousHiddenTextChars, 0);
  const hiddenItems = pages.reduce((sum, page) => sum + page.suspiciousHiddenItems, 0);
  const hiddenText = pages
    .map((page) => page.suspiciousHiddenText)
    .filter((text) => text.length > 0)
    .join(" ");
  const warnings: string[] = [];
  const addWarning = (message: string): void => {
    if (message && !warnings.includes(message)) warnings.push(message);
  };
  const isScanned = pageCount > 0 && extractedChars < SCANNED_CHAR_THRESHOLD;
  if (isScanned || pageCount === 0) {
    addWarning(
      `Scanned or image-only PDF detected: only ${extractedChars} text characters extracted ` +
        `across ${pageCount} page(s); OCR or a text-based PDF is required instead of silently scoring 0%.`,
    );
  }
  for (const page of pages) {
    for (const warning of page.warnings) addWarning(warning);
  }
  if (hiddenChars > 0) {
    addWarning(
      `Suspicious hidden/tiny text detected across PDF (${hiddenItems} item(s), ${hiddenChars} chars; ` +
        `invisible paint, tiny font, or off-page coordinates); excluded from resume text and flagged for jd-copy-guard.`,
    );
  }
  const pageTexts = pages.map((page) => page.text);
  const allLines = pages.flatMap((page) => page.lines);
  return {
    sourceFormat: "pdf",
    text: pageTexts.join("\n"),
    lines: allLines,
    pages: pageTexts,
    pageCount,
    lineCount: pages.reduce((sum, page) => sum + page.lines.length, 0),
    extractedChars,
    isScanned,
    warnings,
    suspiciousHiddenTextChars: hiddenChars,
    suspiciousHiddenItems: hiddenItems,
    suspiciousHiddenText: hiddenText,
    removedHeaderFooterLines: removed,
    pageExtractions: pages,
  };
}
