import { readFileSync } from "node:fs";
import { Ajv2020 } from "ajv/dist/2020.js";
import { describe, expect, it } from "vitest";
import { DEFAULT_PACK_CATALOG, resolveModelPack, validatePackCatalog } from "../src/catalog/index.js";
import type { AvailablePack } from "../src/catalog/index.js";

const spec = new URL("../../spec/schema/", import.meta.url);
const urn = "urn:localats:spec:";
const schemas = ["model-manifest-v1", "audit-report-v1", "model-catalog-v1", "tool-audit-v1", "tool-triage-v1",
  "tool-extract-v1", "tool-model-status-v1", "tool-error-v1"];
const ajv = new Ajv2020({ strictRequired: false, strictTypes: false, formats: {
  date: (date: string) => /^\d{4}-\d{2}-\d{2}$/.test(date)
    && Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0, 10) === date,
} });
for (const schema of schemas) ajv.addSchema(JSON.parse(readFileSync(new URL(`${schema}.schema.json`, spec), "utf8")));
const validate = (schema: string, data: unknown) => Boolean(ajv.getSchema(urn + schema)!(data));

const pack = DEFAULT_PACK_CATALOG[0] as AvailablePack;
const plans = DEFAULT_PACK_CATALOG.filter(({ status }) => status === "planned");
const model = { id: pack.id, version: pack.version, backend: "onnx", runtime: "wasm", sha256: pack.manifest.sha256 };
const engine = { modelId: pack.id, modelVersion: pack.version, runtime: "browser-wasm", executionProfileId: pack.executionProfile.id };
const resolved = resolveModelPack({ runtime: "browser-wasm", jdText: "We are looking for a software engineer with experience in Python." });
if (!resolved.ok) throw new Error("Expected a qualified pack");
const { routing } = resolved;
const coverage = { matchScore: 80, verdict: "Strong Match", requiredSupported: 1, requiredTotal: 1,
  preferredSupported: 0, preferredTotal: 0, mandatoryGaps: 0, coverageComplete: true };

describe("T0 tool contracts", () => {
  it("keeps planned entries metadata-only and checks available descriptor identity", () => {
    expect(validate("model-catalog-v1", DEFAULT_PACK_CATALOG)).toBe(true);
    expect(validate("model-catalog-v1", [{ ...plans[0], manifest: pack.manifest }])).toBe(false);
    expect(validate("model-catalog-v1", [{ ...pack, tokenizerBytes: 0 }])).toBe(false);
    expect(() => validatePackCatalog([{ ...pack, version: "1.0.0" }])).toThrow("binding");
    expect(() => validatePackCatalog([{ ...pack, manifest: { ...pack.manifest, filename: "localats-v1-other.onnx" } }])).toThrow("manifest");
  });

  it("allows only the summary projection or a canonical full audit", () => {
    const audit = { schemaVersion: "localats.tool.audit.v1", kind: "summary",
      routing, engine, privacyApplied: true, evaluationDate: "2026-12-18", score: coverage };
    expect(validate("tool-audit-v1", audit)).toBe(true);
    for (const field of ["filename", "resumeText", "findings", "evidenceSpans", "report"]) {
      expect(validate("tool-audit-v1", { ...audit, [field]: "Private content" })).toBe(false);
    }
    const canonical = { schemaVersion: "localats.audit.v1", model, evaluationDate: audit.evaluationDate,
      documentDiagnostics: { resumeWords: 1, resumeTokens: 1, jdTokens: 1, windowCount: 1, warnings: [] },
      timeline: { careerYears: 0, internshipYears: 0, confidence: "partial", intervals: [], excludedIntervals: [], diagnostics: [] },
      copyAudit: { copiedRatio: 0, copiedSpans: [], flaggedRequirementIds: [] },
      score: { ...coverage, mandatoryGaps: [], earnedPoints: 2, maxPoints: 2 }, findings: [] };
    const { coverageComplete: _omitted, ...score } = canonical.score;
    const full = { schemaVersion: audit.schemaVersion, kind: "full", routing, engine,
      privacyApplied: false, report: { ...canonical, score } };
    expect(validate("tool-audit-v1", full)).toBe(true);
    expect(validate("tool-audit-v1", { ...full, report: { ...full.report, arbitrary: true } })).toBe(false);
  });

  it("declares exclusive source inputs, narrow selectors and real dates", () => {
    const input = { resume_text: "Work", job_description: "Role" };
    expect(validate("tool-audit-v1#/$defs/input", input)).toBe(true);
    expect(validate("tool-audit-v1#/$defs/input", { ...input, resume_path: "/duplicate" })).toBe(false);
    expect(validate("tool-audit-v1#/$defs/input", { ...input, evaluation_date: "2026-02-29" })).toBe(false);
    expect(validate("tool-triage-v1#/$defs/input", { resume_paths: ["resume.txt"], job_path: "job.txt" })).toBe(true);
    expect(validate("tool-triage-v1#/$defs/input", { resume_paths: [], job_path: "job.txt" })).toBe(false);
    expect(validate("tool-extract-v1#/$defs/input", { file_path: "resume.pdf", diagnostics_only: true })).toBe(true);
    expect(validate("tool-extract-v1#/$defs/input", { file_path: "resume.pdf", model: "auto" })).toBe(false);
    expect(validate("tool-model-status-v1#/$defs/input", {})).toBe(true);
    expect(validate("tool-model-status-v1#/$defs/input", { segment: "auto" })).toBe(false);
  });

  it("requires coherent ranking suppression, opaque IDs and sanitized errors", () => {
    const failure = { schemaVersion: "localats.tool.error.v1", code: "UNSUPPORTED_LANGUAGE_PAIR",
      message: "The job and resume language pair is unqualified.", retryable: false };
    expect(validate("tool-error-v1", failure)).toBe(true);
    expect(validate("tool-error-v1", { ...failure, code: "UNKNOWN" })).toBe(false);
    expect(validate("tool-error-v1", { ...failure, path: "private.txt" })).toBe(false);
    const triage = { schemaVersion: "localats.tool.triage.v1", routing, comparable: false, rankingSuppressed: true,
      comparabilityWarning: "INCOMPLETE_COVERAGE", privacyApplied: true,
      candidates: [{ candidateId: "cand_001", score: coverage, requirementFingerprint: "0".repeat(64) }],
      errors: [{ candidateId: "cand_002", error: failure }] };
    expect(validate("tool-triage-v1", triage)).toBe(true);
    expect(validate("tool-triage-v1", { ...triage, rankingSuppressed: false })).toBe(false);
    expect(validate("tool-triage-v1", { ...triage, candidates: [{ ...triage.candidates[0], filename: "private.txt" }] })).toBe(false);
    const authorized = { ...triage, privacyApplied: false, candidates: [{ ...triage.candidates[0], filename: "resume.txt" }] };
    expect(validate("tool-triage-v1", authorized)).toBe(true);
    expect(validate("tool-triage-v1", { ...authorized, candidates: [{ ...authorized.candidates[0], findings: [] }] })).toBe(false);
  });

  it("separates public document diagnostics and hides the cache path", () => {
    const extract = { schemaVersion: "localats.tool.extract.v1", format: "pdf", wordCount: 0, estimatedTokens: 0,
      diagnostics: { ocrRequired: true, hiddenTextSuspected: false, uncertainLayout: false, warnings: [] } };
    expect(validate("tool-extract-v1", extract)).toBe(true);
    expect(validate("tool-extract-v1", { ...extract, text: "" })).toBe(true);
    expect(validate("tool-extract-v1", { ...extract, prepared: { text: "secret content" } })).toBe(false);
    const status = { schemaVersion: "localats.tool.model-status.v1", activeSession: null, installedModels: [],
      availableModels: [pack], plannedModels: plans, supportedLanguages: ["en"], supportedSegments: ["tech"],
      offlineReady: false, cacheLocationKind: "default" };
    expect(validate("tool-model-status-v1", status)).toBe(true);
    expect(validate("tool-model-status-v1", { ...status, cachePath: "private" })).toBe(false);
  });
});
