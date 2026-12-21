import { strToU8, Zip, ZipPassThrough, zipSync } from "fflate";
import { beforeEach, expect, it, vi } from "vitest";
import { extractDocument, extractDocxResume, extractPdfResume } from "../src/ingest/index.js";

const pdf = vi.hoisted(() => ({
  numPages: 1, items: [] as unknown[], opCount: 0, destroy: vi.fn(), cleanup: vi.fn(),
}));
vi.mock("pdfjs-dist/legacy/build/pdf.mjs", () => ({
  OPS: {},
  getDocument: () => ({
    destroy: pdf.destroy,
    promise: Promise.resolve({ numPages: pdf.numPages, getPage: async () => ({
      getViewport: () => ({ width: 600, height: 800 }),
      cleanup: pdf.cleanup,
      streamTextContent: () => new ReadableStream({
        start(controller) { controller.enqueue({ items: pdf.items }); controller.close(); },
      }),
      getOperatorList: async () => ({ fnArray: Array(pdf.opCount).fill(1), argsArray: [] }),
    }) }),
  }),
}));

const xml = (inside: string) => strToU8(`<w:document><w:p><w:r><w:t>${inside}</w:t></w:r></w:p></w:document>`);
const docx = (body: Uint8Array, level: 0 | 6 = 6) => zipSync({ "word/document.xml": body }, { level });
beforeEach(() => { pdf.items = []; pdf.opCount = 0; pdf.numPages = 1; vi.clearAllMocks(); });

it("returns a unified document with normalized text and extraction diagnostics", async () => {
  const input = docx(xml("Hello &amp; goodbye"));
  expect(await extractDocument(input)).toMatchObject({
    format: "docx", prepared: { text: "Hello & goodbye" }, wordCount: 3,
    estimatedTokens: 4, hiddenTextSuspected: false, uncertainLayout: false, ocrRequired: false, warnings: [],
  });
  expect(await extractDocument(strToU8("%PDF-1.7"))).toMatchObject({ format: "pdf", ocrRequired: true, wordCount: 0 });
});

it("halts when actual inflated XML exceeds its byte budget", () => {
  expect(() => extractDocxResume(docx(xml("x".repeat(16 * 1024 * 1024)), 0))).toThrow("16 MiB");
});

it("rejects excessive actual compression ratios and XML nesting", () => {
  expect(() => extractDocxResume(docx(xml("x".repeat(900_000))))).toThrow("compression ratio");
  const nested = strToU8("<w:x>".repeat(130) + "</w:x>".repeat(130));
  expect(() => extractDocxResume(docx(nested))).toThrow("depth limit");
});

it("rejects duplicate critical XML parts even with streaming descriptors", () => {
  const chunks: Uint8Array[] = [];
  const archive = new Zip((error, chunk) => { if (error) throw error; chunks.push(chunk); });
  for (const text of ["First", "Second"]) {
    const entry = new ZipPassThrough("word/document.xml");
    archive.add(entry);
    entry.push(xml(text), true);
  }
  archive.end();
  const bytes = new Uint8Array(chunks.reduce((size, chunk) => size + chunk.length, 0));
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  expect(() => extractDocxResume(bytes)).toThrow("Duplicate critical DOCX XML part");
});

it("counts skipped archive entries against the entry limit", () => {
  const filler = Object.fromEntries(Array.from({ length: 512 }, (_, n) => [`media/${n}`, new Uint8Array()]));
  const bytes = zipSync({ ...filler, "word/document.xml": xml("Work") }, { level: 0 });
  expect(() => extractDocxResume(bytes)).toThrow("too many entries");
});

it.each([
  ["pages", () => { pdf.numPages = 101; }, "page limit"],
  ["items", () => { pdf.items = Array(5001).fill({}); }, "item limit"],
  ["characters", () => { pdf.items = [{ str: "x".repeat(200001) }]; }, "character limit"],
  ["operators", () => { pdf.opCount = 100001; }, "operator limit"],
] as const)("rejects excess PDF %s and destroys the task", async (kind, configure, message) => {
  configure();
  await expect(extractPdfResume(strToU8("%PDF-1.7"))).rejects.toThrow(message);
  expect(pdf.destroy).toHaveBeenCalledTimes(1);
  if (kind !== "pages") expect(pdf.cleanup).toHaveBeenCalledTimes(1);
});
