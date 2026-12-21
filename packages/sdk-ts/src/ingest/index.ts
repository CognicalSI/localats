import type { DocumentInput, PreparedDocument } from "../types.js";
import { normalizeText } from "./normalize.js";
export { normalizeText, normalizeWithOffsets } from "./normalize.js";
export { extractDocxResume } from "./docx-extractor.js";
export { extractPdfResume, reconstructPageText } from "./pdf-extractor.js";

export interface IngestOptions { pdfWorkerUrl?: string }
export interface ExtractedDocument {
  format: "txt" | "md" | "pdf" | "docx";
  prepared: PreparedDocument;
  wordCount: number;
  estimatedTokens: number;
  ocrRequired: boolean;
  hiddenTextSuspected: boolean;
  uncertainLayout: boolean;
  warnings: string[];
}
const MAX_FILE_BYTES = 25 * 1024 * 1024;

function decodeText(bytes: Uint8Array): string {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder("utf-16le", { fatal: true }).decode(bytes);
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder("utf-16be", { fatal: true }).decode(bytes);
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

async function prepare(input: DocumentInput, options?: IngestOptions, signal?: AbortSignal):
Promise<{ format: ExtractedDocument["format"]; prepared: PreparedDocument; ocrRequired?: boolean }> {
  signal?.throwIfAborted();
  if (typeof input === "string") return { format: "txt", prepared: { text: input, warnings: [] } };
  if ("warnings" in input) return { format: input.pdfLayout ? "pdf" : "txt", prepared: input };
  const size = input instanceof Uint8Array || input instanceof ArrayBuffer ? input.byteLength : input.size;
  if (size > MAX_FILE_BYTES) throw new Error("Document exceeds the 25 MiB input limit");
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input instanceof ArrayBuffer ? input : await input.arrayBuffer());
  signal?.throwIfAborted();
  if (new TextDecoder().decode(bytes.subarray(0, 1024)).includes("%PDF-")) {
    const { extractPdfResume, SCANNED_CHAR_THRESHOLD } = await import("./pdf-extractor.js");
    const pdf = await extractPdfResume(bytes, { workerUrl: options?.pdfWorkerUrl, signal });
    const pdfLayout = pdf.isScanned ? "scanned" : pdf.pageExtractions.some((p) => p.layout === "table-grid") ? "table-grid"
      : pdf.pageExtractions.some((p) => p.layout === "two-column") ? "two-column" : "single-column";
    return { format: "pdf", ocrRequired: pdf.isScanned || pdf.pageExtractions.some((p) => p.charCount < SCANNED_CHAR_THRESHOLD),
      prepared: { text: pdf.text, warnings: pdf.warnings, pdfLayout, hiddenTextDetected: pdf.suspiciousHiddenItems > 0,
        uncertainLayout: pdfLayout === "table-grid" } };
  }
  if (bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04) {
    const { extractDocxResume } = await import("./docx-extractor.js");
    const docx = extractDocxResume(bytes, signal);
    return { format: "docx", prepared: { text: docx.text, warnings: docx.warnings,
      hiddenTextDetected: docx.suspiciousHiddenItems > 0, uncertainLayout: false } };
  }
  const markdown = !(input instanceof ArrayBuffer || input instanceof Uint8Array)
    && (/^text\/markdown(?:;|$)/i.test(input.type) || ("name" in input && /\.md$/i.test(String(input.name))));
  return { format: markdown ? "md" : "txt", prepared: { text: decodeText(bytes), warnings: [] } };
}

export async function extractDocument(input: DocumentInput, options?: IngestOptions, signal?: AbortSignal): Promise<ExtractedDocument> {
  const { format, prepared, ocrRequired = prepared.pdfLayout === "scanned" } = await prepare(input, options, signal);
  const text = normalizeText(prepared.text);
  return {
    format, prepared: { ...prepared, text }, wordCount: text.match(/\S+/gu)?.length ?? 0,
    estimatedTokens: Math.ceil(new TextEncoder().encode(text).length / 4), ocrRequired,
    hiddenTextSuspected: Boolean(prepared.hiddenTextDetected), uncertainLayout: Boolean(prepared.uncertainLayout),
    warnings: [...prepared.warnings],
  };
}

export async function ingest(input: DocumentInput, options?: IngestOptions, signal?: AbortSignal): Promise<PreparedDocument> {
  return (await prepare(input, options, signal)).prepared;
}
