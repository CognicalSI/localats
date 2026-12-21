import { readFileSync } from "node:fs";
import { Ajv2020 } from "ajv/dist/2020.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { strToU8, zipSync } from "fflate";
import { ByteLevelBpeTokenizer, createLocalATS } from "../src/index.js";
import type { ModelManifest, ReaderInput } from "../src/index.js";
import { extractDocxResume, extractPdfResume, ingest, normalizeText, reconstructPageText } from "../src/ingest/index.js";
import { resolveRequirements } from "../src/structure/jd-resolver.js";
import { openBrowserSession } from "../src/runtime/onnx-browser.js";
import { OnnxReader } from "../src/runtime/onnx-reader.js";
import type { Ort } from "../src/runtime/onnx-reader.js";
import { getCachedModelManifest, loadPack, sha256, validateManifest } from "../src/runtime/pack-store.js";
import { MockReader, calibration } from "./helpers/reader.js";

const tokenizerJson = { model: { type: "BPE", vocab: { "[CLS]": 1, "[SEP]": 2, "[UNK]": 3 } } };
const tokenizer = new ByteLevelBpeTokenizer(tokenizerJson);
const input = { resume: "Engineer | 2015 - 2021\nDesigned APIs and built Redis.", jobDescription:
  "Requirements\n- 8 years of experience\n- Experience with Redis\nPreferred\n- TypeScript", evaluationDate: "2026-12-18" };
const ajv = new Ajv2020({ formats: { date: /^\d{4}-\d{2}-\d{2}$/ } });
const schema = (name: string) => ajv.compile(JSON.parse(readFileSync(new URL(`../../spec/schema/${name}.schema.json`, import.meta.url), "utf8")));

afterEach(() => vi.unstubAllGlobals());

describe("audit lifecycle", () => {
  it("returns a schema-valid report with normalized contiguous membership and a complete trace", async () => {
    const reader = new MockReader(tokenizer);
    const ats = await createLocalATS({ backend: reader });
    const report = await ats.audit(input);
    const validate = schema("audit-report-v1");
    expect(validate(JSON.parse(JSON.stringify(report))), JSON.stringify(validate.errors)).toBe(true);
    expect(report.findings).toHaveLength(3);
    expect(report.findings[0].trace).toEqual({ neuralLabel: "supported", rulesApplied: ["tenure_shortfall"], finalLabel: "partial" });
    expect(reader.calls).toHaveLength(2);
    for (const mask of reader.calls[1].membership) {
      expect(mask.reduce((a, b) => a + b)).toBeCloseTo(1);
      const nonzero = mask.flatMap((weight, i) => weight > 0 ? [i] : []);
      expect(nonzero.at(-1)! - nonzero[0] + 1).toBe(nonzero.length);
      expect(nonzero.at(-1)).toBeLessThan(reader.calls[1].resumeStart - 1);
    }
    await ats.dispose();
    await expect(ats.audit(input)).rejects.toThrow("disposed");
  });

  it("does not split a sentence when a mid-sentence experience phrase follows a period", () => {
    const job = "Designing: Build reliable services. Your experience will be leveraged to design systems. You will contribute to architecture.";
    const requirements = resolveRequirements(job);
    expect(requirements.some(({ quote }) => quote === "Your experience" ||
      quote.startsWith("will be leveraged"))).toBe(false);
  });

  it("reuses a joint first pass when BIO leaves the scored requirement spans intact", async () => {
    class JointReader extends MockReader {
      readonly independentBio = true;
    }
    const reader = new JointReader(tokenizer);
    const ats = await createLocalATS({ backend: reader });
    const baseline = await createLocalATS({ backend: new MockReader(tokenizer) });
    expect(await ats.audit(input)).toEqual(await baseline.audit(input));
    expect(reader.calls).toHaveLength(1);
    expect(reader.calls[0].membership).toHaveLength(3);
    await ats.dispose();
    await baseline.dispose();
  });

  it("reruns the first window if BIO adds a requirement that was not scored", async () => {
    class JointReader extends MockReader {
      readonly independentBio = true;
      override async score(request: ReaderInput) {
        const response = await super.score(request);
        response.bio[1] = [0, 1, 0, 0, 0];
        return response;
      }
    }
    const reader = new JointReader(tokenizer);
    const ats = await createLocalATS({ backend: reader });
    const report = await ats.audit({ ...input, jobDescription: "Redis" });
    expect(report.findings.map(({ text }) => text)).toEqual(["Redis"]);
    expect(reader.calls).toHaveLength(2);
    await ats.dispose();
  });

  it("stops at the first cancelled window and allows another audit", async () => {
    const controller = new AbortController();
    class CancelReader extends MockReader {
      override async score(request: ReaderInput) {
        const response = await super.score(request);
        if (this.calls.length === 2) controller.abort();
        return response;
      }
    }
    const reader = new CancelReader(tokenizer);
    const ats = await createLocalATS({ backend: reader });
    await expect(ats.audit({ ...input, resume: input.resume.repeat(20), signal: controller.signal })).rejects.toMatchObject({ name: "AbortError" });
    expect(reader.calls).toHaveLength(2);
    expect((await ats.audit(input)).findings).toHaveLength(3);
    await ats.dispose();
  });

  it("emits long-JD diagnostics and retains qualification bullets", async () => {
    const ats = await createLocalATS({ backend: new MockReader(tokenizer) });
    const report = await ats.audit({ ...input, jobDescription: "About us\n" + "Company description ".repeat(150) + "\n" + input.jobDescription });
    expect(report.documentDiagnostics.jdTrimmedFromTokens).toBeGreaterThan(2048);
    expect(report.documentDiagnostics.warnings).toContain("jd_trimmed");
    expect(report.documentDiagnostics.scoredRequirements).toBeGreaterThan(0);
    expect(report.documentDiagnostics.coverageComplete).toBe(true);
    expect(report.findings.map(({ text }) => text)).toContain("Experience with Redis");
    await ats.dispose();
  });

  it("rejects unknown scoring policies strictly", async () => {
    await expect(createLocalATS({ backend: new MockReader(tokenizer), policy: "bogus" as never }))
      .rejects.toThrow("Unknown LocalATS scoring policy");
  });
});

describe("runtime startup", () => {
  it("opens only WASM when the caller omits a browser runtime", async () => {
    const session = { run: vi.fn(), release: vi.fn() };
    const create = vi.fn(async () => session);
    const ort = { InferenceSession: { create } } as unknown as Ort;
    const result = await openBrowserSession(ort, new Uint8Array(), tokenizer);
    expect(result.runtime).toBe("wasm");
    expect(create).toHaveBeenCalledExactlyOnceWith(new Uint8Array(), { executionProviders: ["wasm"] });
    expect(session.run).not.toHaveBeenCalled();
  });

  it("releases a WebGPU session with NaN logits and records the WASM fallback", async () => {
    class Tensor {
      constructor(readonly type: string, readonly data: ArrayLike<number | bigint>, readonly dims: number[]) {}
    }
    const release = vi.fn(async () => {});
    const run = vi.fn(async (feeds: Record<string, Tensor>) => {
      expect(feeds.input_ids.dims).toEqual([1, 8]);
      expect(Array.from(feeds.resume_mask.data)).toEqual([0, 0, 0, 0, 1, 1, 1, 0]);
      return { req_bio_logits: { data: new Float32Array(40) }, support_logits: { data: [NaN, 0, 0, 0] },
        evidence_logits: { data: new Float32Array(8) } };
    });
    const create = vi.fn(async (_: Uint8Array, options: { executionProviders: string[] }) => ({
      run, release: options.executionProviders[0] === "webgpu" ? release : async () => {},
    }));
    const result = await openBrowserSession({ Tensor, InferenceSession: { create } } as unknown as Ort,
      new Uint8Array([1, 2]), tokenizer, "webgpu");
    expect(result).toMatchObject({ runtime: "wasm", fallbackReason: expect.stringMatching(/non-finite/) });
    expect(create.mock.calls.map(([, { executionProviders }]) => executionProviders[0])).toEqual(["webgpu", "wasm"]);
    expect(release).toHaveBeenCalledOnce();
  });

  it("guards reader getters before load and accepts explicit maxTokens overrides", () => {
    const reader = new OnnxReader({ tokenizerJson }, async () => { throw new Error("unused"); }, undefined, 7997);
    expect(() => reader.maxTokens).toThrow("Load the LocalATS reader first");
    expect(() => reader.tokenizer).toThrow("Load the LocalATS reader first");
    expect(() => reader.calibration).toThrow("Load the LocalATS reader first");
    expect(() => new OnnxReader({ tokenizerJson }, async () => { throw new Error("unused"); }, undefined, 0)).toThrow("maxTokens");
    expect(() => validateManifest({ ...({
      schemaVersion: "localats.model.v1", id: "localats-v1-fixture", version: "1.0.0",
      filename: "localats-v1-fixture.onnx", bytes: 1, sha256: "0".repeat(64), maxTokens: 7999,
      calibration,
    }), windowMaxTokens: 4 })).toThrow("Invalid LocalATS v1 model manifest");
  });

  it("refuses to cache unvalidated model metadata", async () => {
    const put = vi.fn(async () => {});
    vi.stubGlobal("caches", { open: async () => ({
      match: async () => undefined,
      put,
    }) });
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{\"schemaVersion\":\"bad\"}")));
    await expect(loadPack({ baseUrl: "https://offline.test/models" })).rejects.toThrow();
    expect(put).not.toHaveBeenCalled();
  });

  it("verifies isolated in-memory bytes before any runtime is imported", async () => {
    const bytes = new Uint8Array([1, 2, 3]);
    const manifest: ModelManifest = {
      schemaVersion: "localats.model.v1", id: "localats-v1-fixture", version: "1.0.0",
      filename: "localats-v1-fixture.onnx", bytes: 3, sha256: await sha256(bytes.buffer),
      maxTokens: 7999, calibration,
    };
    expect(schema("model-manifest-v1")(manifest)).toBe(true);
    const fetch = vi.fn(() => { throw new Error("Unexpected network request"); });
    vi.stubGlobal("fetch", fetch);
    const loaded = await loadPack({ bytes, manifest, tokenizerJson });
    bytes[0] = 0;
    expect(loaded.bytes[0]).toBe(1);
    await expect(loadPack({ bytes, manifest, tokenizerJson })).rejects.toThrow("SHA-256");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("uses the pinned manifest and reuses both verified assets on a cached online load", async () => {
    const bytes = new Uint8Array([1, 2, 3]);
    const tokenizerBytes = new TextEncoder().encode(JSON.stringify(tokenizerJson));
    const manifest: ModelManifest = {
      schemaVersion: "localats.model.v1", id: "localats-v1-fixture", version: "1.0.0",
      filename: "localats-v1-fixture.onnx", bytes: bytes.length, sha256: await sha256(bytes.buffer),
      tokenizerSha256: await sha256(tokenizerBytes.buffer), maxTokens: 7999, calibration,
    };
    const baseUrl = "https://offline.test/models";
    const cache = new Map<string, Response>();
    vi.stubGlobal("navigator", { onLine: true });
    vi.stubGlobal("caches", { open: async () => ({
      match: async (key: string) => cache.get(key)?.clone(),
      put: async (key: string, value: Response) => { cache.set(key, value.clone()); },
    }) });
    const fetch = vi.fn(async (address: string) => {
      if (address.endsWith(manifest.filename)) return new Response(bytes);
      if (address.endsWith("/tokenizer.json")) return new Response(tokenizerBytes);
      throw new Error("Unexpected request");
    });
    vi.stubGlobal("fetch", fetch);
    expect(await getCachedModelManifest(baseUrl, manifest)).toBeUndefined();
    await loadPack({ baseUrl, manifest });
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      `${baseUrl}/${manifest.filename}`, `${baseUrl}/tokenizer.json`,
    ]);
    expect(await getCachedModelManifest(baseUrl, manifest)).toEqual(manifest);
    fetch.mockClear();
    expect((await loadPack({ baseUrl, manifest })).bytes).toEqual(bytes);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("caches a streamed model and reloads verified bytes when offline", async () => {
    const bytes = new Uint8Array([1, 2, 3]);
    const manifest: ModelManifest = {
      schemaVersion: "localats.model.v1", id: "localats-v1-fixture", version: "1.0.0",
      filename: "localats-v1-fixture.onnx", bytes: 3, sha256: await sha256(bytes.buffer),
      maxTokens: 7999, calibration,
    };
    const cache = new Map<string, Response>();
    const fetch = vi.fn(async () => new Response(bytes));
    vi.stubGlobal("fetch", fetch);
    vi.stubGlobal("caches", { open: async () => ({
      match: async (key: string) => cache.get(key)?.clone(),
      put: async (key: string, value: Response) => { cache.set(key, value.clone()); },
    }) });
    const progress = vi.fn();
    const source = { baseUrl: "https://offline.test/models", manifest, tokenizerJson };
    await loadPack(source, progress);
    expect(progress).toHaveBeenCalledWith(3, 3);
    fetch.mockRejectedValue(new Error("Offline"));
    expect((await loadPack(source)).bytes).toEqual(bytes);
    expect(fetch).toHaveBeenCalledOnce();
    const key = Array.from(cache.keys())[0];
    cache.set(key, new Response(new Uint8Array([0, 2, 3])));
    await expect(loadPack(source)).rejects.toThrow("Offline");
  });
});

const line = (text: string, x: number, y: number, fontSize = 12) => ({ text, x, y, width: 90, height: 12, fontSize });
function pdfWithContent(commands: string, mediaBox: number[] = [0, 0, 600, 800]): Uint8Array {
  const pageBox = `[${mediaBox.join(" ")}]`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox ${pageBox} /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${commands.length} >>\nstream\n${commands}\nendstream`,
  ];
  let body = "%PDF-1.4\n";
  const offsets = ["0000000000 65535 f \n"];
  for (const [i, value] of objects.entries()) {
    offsets.push(`${String(body.length).padStart(10, "0")} 00000 n \n`);
    body += `${i + 1} 0 obj\n${value}\nendobj\n`;
  }
  return strToU8(body + `xref\n0 6\n${offsets.join("")}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${body.length}\n%%EOF\n`);
}

describe("offline ingestion", () => {
  it("normalizes NFC and PDF ligatures", () => {
    expect(normalizeText("cafe\u0301\r\nﬁrst so\u00adft\u200b")).toBe("café\nfirst soft");
  });

  it("reconstructs two columns and excludes tiny and hidden items", () => {
    const columns = Array.from({ length: 8 }, (_, i) => [
      line(`Role ${i} at Acme`, 30, 720 - 26 * i),
      line(`Skill list ${i}`, 350 + (i % 2) * 14, 714 - 24 * i),
    ]).flat();
    const page = reconstructPageText([...columns,
      line("tiny secret", 10, 150, 1),
      { ...line("white text", 10, 120), hidden: true },
    ], 600, 800);
    expect(page.layout).toBe("two-column");
    expect(page.text).toContain("Role 0");
    expect(page.text).toContain("Skill list 7");
    expect(page.suspiciousHiddenItems).toBe(2);
  });

  it("extracts DOCX body, table, header, and footer without a browser", () => {
    const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
    const result = extractDocxResume(zipSync({
      "word/header1.xml": strToU8(`<w:hdr>${p("Name &amp; contact")}</w:hdr>`),
      "word/document.xml": strToU8(`<w:document><w:body>${p("Work Experience")}<w:tbl><w:tr><w:tc>${p("CTO")}</w:tc><w:tc>${p("2018 to 2022")}</w:tc></w:tr></w:tbl></w:body></w:document>`),
      "word/footer1.xml": strToU8(`<w:ftr>${p("Portfolio")}</w:ftr>`),
    }));
    expect(result.text).toBe("Name & contact\nWork Experience\nCTO | 2018 to 2022\nPortfolio");
  });

  it("flags white and invisible PDF text and detects image-only input", async () => {
    const pdf = pdfWithContent(
      "BT /F1 12 Tf 40 720 Td (The visible career history contains enough characters to audit this example.) Tj ET\n" +
      "BT /F1 12 Tf 40 700 Td 1 1 1 rg (White filler text) Tj ET\n" +
      "BT /F1 12 Tf 40 680 Td 0 0 0 rg 3 Tr (Invisible filler text) Tj ET",
    );
    const extracted = await extractPdfResume(pdf);
    expect(extracted.text).toMatch(/^The visible career history/);
    expect(extracted.text).not.toMatch(/filler/);
    expect(extracted.suspiciousHiddenItems).toBe(2);
    const nearWhite = await extractPdfResume(pdfWithContent(
      "BT /F1 12 Tf 40 720 Td (The visible career history contains enough characters to audit this example.) Tj ET\n" +
      "BT /F1 12 Tf 40 700 Td 0.97 0.97 0.97 rg (Near white filler text) Tj ET",
    ));
    expect(nearWhite.text).not.toMatch(/filler/);
    expect(nearWhite.suspiciousHiddenItems).toBe(1);
    expect((await extractPdfResume(pdfWithContent(""))).isScanned).toBe(true);
  });

  it("uses viewport-transformed coordinates for shifted CropBox PDFs", async () => {
    const pdf = pdfWithContent(
      "BT /F1 12 Tf 140 850 Td (Shifted visible career history for a cropped resume page.) Tj ET",
      [100, 100, 700, 900],
    );
    const extracted = await extractPdfResume(pdf);
    expect(extracted.text).toContain("Shifted visible career history");
    expect(extracted.suspiciousHiddenItems).toBe(0);
  });

  it("extracts DOCX layout tables, skips fallback/deleted runs, and strips hidden runs", () => {
    const p = (text: string, rpr = "") => `<w:p><w:r>${rpr ? `<w:rPr>${rpr}</w:rPr>` : ""}<w:t>${text}</w:t></w:r></w:p>`;
    const result = extractDocxResume(zipSync({
      "word/document.xml": strToU8(`<w:document><w:body>
        <w:tbl><w:tr><w:tc>${p("First cell line")}${p("Second cell line")}</w:tc><w:tc>${p("Right column")}</w:tc></w:tr></w:tbl>
        <w:p><w:r><w:t>2019\u20112021 Role</w:t></w:r><w:r><w:rPr><w:vanish/></w:rPr><w:t>Vanished</w:t></w:r>
        <w:r><w:rPr><w:color w:val="FFFFFF"/></w:rPr><w:t>WhiteText</w:t></w:r></w:p>
        <w:p><w:r><w:t>Keep</w:t></w:r><w:del><w:r><w:t>Deleted</w:t></w:r></w:del></w:p>
        <mc:AlternateContent><mc:Choice><w:txbxContent>${p("ChoiceBox")}</w:txbxContent></mc:Choice>
        <mc:Fallback><w:txbxContent>${p("FallbackBox")}</w:txbxContent></mc:Fallback></mc:AlternateContent>
        <w:tbl><w:tr><w:tc>${p("Outer")}<w:tbl><w:tr><w:tc>${p("Nested")}</w:tc><w:tc>${p("Jan 2020 - Jan 2022")}</w:tc></w:tr></w:tbl></w:tc></w:tr></w:tbl>
      </w:body></w:document>`),
    }));
    expect(result.text).toContain("First cell line | Right column");
    expect(result.text).toContain("Second cell line");
    expect(result.text).toContain("2019-2021 Role");
    expect(result.text).toContain("Keep");
    expect(result.text).toContain("ChoiceBox");
    expect(result.text).toContain("Nested | Jan 2020 - Jan 2022");
    expect(result.text).not.toContain("Vanished");
    expect(result.text).not.toContain("WhiteText");
    expect(result.text).not.toContain("Deleted");
    expect(result.text).not.toContain("FallbackBox");
    expect(result.suspiciousHiddenItems).toBe(2);
  });

  it("checks ZIP magic fully and decodes UTF-16 text files", async () => {
    expect((await ingest(new TextEncoder().encode("PKI Engineer\nBuilt systems"))).text).toContain("PKI Engineer");
    const utf16 = new Uint8Array([0xff, 0xfe, 0x41, 0x00, 0x0a, 0x00, 0x42, 0x00]);
    expect((await ingest(utf16)).text).toBe("A\nB");
  });
});

describe("worker RPC", () => {
  it("cancels an active request without blocking a subsequent audit", async () => {
    const { createWorkerATS } = await import("../src/runtime/onnx-worker.js");
    const messages: { action: string; id: number }[] = [];
    class FakeWorker {
      onmessage?: (event: { data: object }) => void;
      postMessage(request: { id: number; action: string }) {
        messages.push(request);
        if (request.action === "create" || request.action === "audit" && request.id > 1) {
          const result = request.action === "create" ? { persisted: false, identity: {
            modelId: "localats-v1-fixture", modelVersion: "1.0.0", modelSha256: "0".repeat(64),
            tokenizerSha256: "0".repeat(64), executionProfileId: "localats-v1-4096-strict", runtime: "wasm",
          } } : undefined;
          queueMicrotask(() => this.onmessage?.({ data: { id: request.id, result } }));
        }
      }
      terminate() {}
    }
    vi.stubGlobal("Worker", FakeWorker);
    const ats = await createWorkerATS({ model: { tokenizerJson }, runtime: "wasm" });
    const controller = new AbortController();
    const audit = ats.audit({ ...input, signal: controller.signal });
    controller.abort();
    await expect(audit).rejects.toMatchObject({ name: "AbortError" });
    expect(messages.map(({ action, id }) => [action, id])).toEqual([["create", 0], ["audit", 1], ["abort", 1]]);
    await expect(ats.audit(input)).resolves.toBeUndefined();
    await ats.dispose();
  });
});
