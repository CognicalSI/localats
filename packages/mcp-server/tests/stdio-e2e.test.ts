import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { afterEach, beforeEach, expect, it } from "vitest";
import { ajv, expectSchema } from "./frozen-schemas.js";
import { tempDirectory, packFixture, writeFlatPack } from "./helpers.js";
import { readerOnnx } from "./fixtures/reader-onnx.js";
import { Stdio } from "./stdio.js";

function projected(result: CallToolResult, name: string) {
  expectSchema(result.structuredContent, name);
  expect(result.content).toEqual([{ type: "text", text: JSON.stringify(result.structuredContent) }]);
  expect(result.isError === true).toBe(name === "tool-error-v1");
  return result.structuredContent;
}

const sentinel = "sentinel.private@example.test";
const resume = `Profile\nI have worked in software engineering for several years and built Python Kubernetes services.\n${sentinel}`;
const german = "Ich arbeite in der Entwicklung und habe in den letzten Jahren mit dem Team an vielen Projekten gearbeitet.";
const job = "We are hiring an engineer to develop software with Python and Kubernetes.\nRequirements\n- Experience with Python";
const boundaryJob = `${job}\nResponsibilities\nCoordinate structured team reviews.`;
const fixture = packFixture("stdio", "1.1.0", readerOnnx([8, 0, 0, 0], 320));

let scratch: Awaited<ReturnType<typeof tempDirectory>>;
let models: string, documents: string, source: string;
let active: Stdio[];

beforeEach(async () => {
  scratch = await tempDirectory();
  models = join(scratch.path, "pack");
  documents = join(scratch.path, "documents");
  source = join(documents, "private-resume.txt");
  active = [];
  await mkdir(documents);
  await writeFile(source, resume);
  await writeFlatPack(models, fixture);
});
afterEach(async () => {
  try {
    for (const server of active) {
      expect(await server.eof()).toEqual([0, null]);
      expect(server.invalidLines).toBe(0);
      expect(server.stderr).not.toContain(sentinel);
    }
  } finally { await scratch.close(); }
});

function start(flags: string[] = [], { modelDir = models, parserProbe = false } = {}) {
  const server = new Stdio(["--allow-dir", documents, "--model-dir", modelDir, "--ort-threads", "1", ...flags], {
    catalog: [fixture.pack], parserProbe,
  });
  active.push(server);
  return server;
}

it("uses verified native inference and projects all four tools through frozen DTOs and JSON-RPC", async () => {
  const server = start();
  const tools = await server.list();
  expect(tools.map((tool) => tool.name)).toEqual(["audit_resume", "batch_triage", "extract_document", "model_status"]);
  const inputExamples = [{ resume_text: resume, job_description: job }, { resume_paths: [source], job_description: job },
    { file_path: source, diagnostics_only: true }, {}];
  for (const [index, tool] of tools.entries()) {
    expect(tool.annotations).toEqual({ readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false });
    const validate = ajv.compile(tool.inputSchema);
    expect(validate(inputExamples[index])).toBe(true);
    expect(validate({ ...inputExamples[index], privateExtra: sentinel })).toBe(false);
  }
  expect(ajv.compile(tools[0].inputSchema)({ ...inputExamples[0], resume_path: source })).toBe(false);
  expect(ajv.compile(tools[0].inputSchema)({ ...inputExamples[0], evaluation_date: "0000-02-29" })).toBe(false);
  expect(ajv.compile(tools[1].inputSchema)({ ...inputExamples[1], resume_dir: documents })).toBe(false);
  expect(ajv.compile(tools[2].inputSchema)({ ...inputExamples[2], segment: "tech" })).toBe(false);
  expect(ajv.compile(tools[3].inputSchema)({ language: "auto" })).toBe(false);

  expect(projected(await server.call("model_status"), "tool-model-status-v1")).toMatchObject({
    cacheLocationKind: "custom", offlineReady: true, activeSession: null,
    installedModels: [{ integrity: "verified" }],
  });
  ajv.validate("urn:localats:spec:model-catalog-v1", [fixture.pack]);
  expect(ajv.errors).toBeNull();
  const audit = projected(await server.call("audit_resume", {
    resume_path: source, job_description: job, evaluation_date: "2026-12-18",
  }), "tool-audit-v1");
  expect(audit).toMatchObject({ kind: "summary", privacyApplied: true, engine: { runtime: "node-cpu" } });
  expect(projected(await server.call("model_status"), "tool-model-status-v1")).toMatchObject({
    activeSession: { modelId: fixture.pack.id },
  });
  expect(projected(await server.call("extract_document", { file_path: source, diagnostics_only: true }), "tool-extract-v1"))
    .toMatchObject({ format: "txt" });
  expect(projected(await server.call("batch_triage", {
    resume_paths: [source], job_description: job,
  }), "tool-triage-v1")).toMatchObject({ comparable: true, rankingSuppressed: false });
  expect(server.frames.some(({ method }) => method === "notifications/progress")).toBe(false);
  expect(JSON.stringify(server.frames)).not.toContain(sentinel);
  expect(JSON.stringify(server.frames)).not.toContain(documents);
});

it("suppresses incompatible rankings from real synthetic BIO and excludes unqualified language or parse results", async () => {
  const server = start();
  const paths = [source, join(documents, "longer.txt"), join(documents, "german.txt"), join(documents, "empty.txt")];
  await writeFile(paths[1], resume + "\n" + "Additional training and work in the technology team. ".repeat(9));
  await writeFile(paths[2], german);
  await writeFile(paths[3], "\n");
  await server.list();
  const result = projected(await server.call("batch_triage", {
    resume_paths: paths, job_description: boundaryJob, evaluation_date: "2026-12-18", top_k: 1,
  }, 0), "tool-triage-v1");
  expect(result).toMatchObject({
    comparable: false, rankingSuppressed: true, comparabilityWarning: "REQUIREMENT_FINGERPRINT_MISMATCH",
    candidates: [{ candidateId: "cand_001" }],
    errors: [{ candidateId: "cand_003", error: { code: "UNSUPPORTED_LANGUAGE_PAIR" } },
      { candidateId: "cand_004", error: { code: "PARSE_FAILED" } }],
  });
  expect(server.frames.filter(({ method }) => method === "notifications/progress").map(({ params }) => params))
    .toEqual(paths.map((_, index) => ({ progressToken: 0, progress: index + 1, total: paths.length })));
  expect(JSON.stringify(result)).not.toContain(sentinel);
});

it("sanitizes all error projections and applies disclosure and routing before model initialization", async () => {
  const server = start([], { modelDir: join(scratch.path, "missing") });
  await server.list();
  const args = { resume_text: resume, job_description: job };
  const cases: Array<[string, Record<string, unknown>, string]> = [
    ["audit_resume", { ...args, resume_text: german, job_description: german }, "UNSUPPORTED_LANGUAGE"],
    ["audit_resume", { ...args, resume_text: german }, "UNSUPPORTED_LANGUAGE_PAIR"],
    ["audit_resume", { ...args, segment: "legal", allow_fallback: false }, "UNSUPPORTED_SEGMENT"],
    ["audit_resume", { ...args, include_quotes: true }, "DISCLOSURE_DENIED"],
    ["audit_resume", { ...args, evaluation_date: "2026-02-29" }, "PARSE_FAILED"],
    ["audit_resume", { ...args, evaluation_date: "0000-02-29" }, "PARSE_FAILED"],
    ["audit_resume", { ...args, resume_path: source }, "PARSE_FAILED"],
    ["audit_resume", args, "MODEL_NOT_INSTALLED"],
    ["batch_triage", { resume_paths: [source], job_description: job, redact_pii: false }, "DISCLOSURE_DENIED"],
    ["batch_triage", { resume_paths: Array(101).fill(source), job_description: job }, "BATCH_LIMIT_EXCEEDED"],
    ["extract_document", { file_path: source }, "DISCLOSURE_DENIED"],
    ["extract_document", { file_path: models, diagnostics_only: true }, "ACCESS_DENIED"],
    ["model_status", { unknown: sentinel }, "PARSE_FAILED"],
  ];
  for (const [name, input, code] of cases) {
    const result = projected(await server.call(name, input), "tool-error-v1");
    expect(result).toMatchObject({ code });
    if (code === "MODEL_NOT_INSTALLED") expect(result!.action).toBe(`Run: localats model install ${fixture.pack.id}`);
    if (code.startsWith("UNSUPPORTED_")) expect(result).toMatchObject({
      supportedLanguages: ["en"], supportedSegments: ["tech"], availableModels: [fixture.pack.id],
    });
  }
  expect(JSON.stringify(server.frames)).not.toContain(sentinel);
  expect(JSON.stringify(server.frames)).not.toContain(documents);
});

it("includes full report and document text only with the operator grant and explicit tool request", async () => {
  const server = start(["--allow-document-text"]);
  await server.list();
  const full = projected(await server.call("audit_resume", {
    resume_text: resume, job_description: job, include_quotes: true,
  }), "tool-audit-v1");
  expect(full).toMatchObject({ kind: "full", privacyApplied: false });
  const extract = projected(await server.call("extract_document", { file_path: source }), "tool-extract-v1");
  expect(extract).toMatchObject({ text: resume });
});

it("bounds global requests, handles real MCP cancellation and shuts down on EOF", async () => {
  const hanging = join(documents, "hanging.txt");
  await writeFile(hanging, "hang");
  const server = start([], { parserProbe: true });
  await server.list();
  const params = { arguments: { file_path: hanging, diagnostics_only: true }, name: "extract_document" };
  const ids = Array.from({ length: 3 }, () => server.request("tools/call", params));
  expect(projected(await server.call("model_status"), "tool-error-v1")).toMatchObject({ code: "QUEUE_SATURATED" });
  for (const requestId of ids) server.notify("notifications/cancelled", { requestId, reason: sentinel });
  let recovered = false;
  for (let attempt = 0; attempt < 30 && !recovered; attempt++) {
    const result = await server.call("extract_document", { file_path: source, diagnostics_only: true });
    if (result.isError) expect(projected(result, "tool-error-v1")).toMatchObject({ code: "QUEUE_SATURATED" });
    else {
      projected(result, "tool-extract-v1");
      recovered = true;
    }
  }
  expect(recovered).toBe(true);
  expect(server.frames.some(({ id }) => ids.includes(id ?? -1))).toBe(false);
  expect(JSON.stringify(server.frames)).not.toContain(sentinel);
  // EOF occurs with a parser already resident and an unresolved request.
  server.request("tools/call", params);
});
