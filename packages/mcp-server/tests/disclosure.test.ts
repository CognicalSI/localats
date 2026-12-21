import { readFileSync } from "node:fs";
import { Ajv2020 } from "ajv/dist/2020.js";
import { expect, it } from "vitest";
import { resolveModelPack } from "@cognical/localats/catalog";
import { projectAuditFull, projectAuditSummary, projectExtractResult, projectTriageRow, redactPii } from "../dist/disclosure.js";
import { ToolError } from "../dist/errors.js";
import { ModelPackStore } from "../dist/pack-store.js";
import { packConfig, packFixture, tempDirectory } from "./helpers.js";
import type { AuditReportV1, ExtractedDocument, SessionIdentity } from "@cognical/localats";

const ajv = new Ajv2020({ strictRequired: false, strictTypes: false, formats: { date: /^\d{4}-\d{2}-\d{2}$/ } });
for (const name of ["audit-report-v1", "model-manifest-v1", "model-catalog-v1", "tool-audit-v1", "tool-triage-v1",
  "tool-extract-v1", "tool-error-v1", "tool-model-status-v1"]) {
  ajv.addSchema(JSON.parse(readFileSync(new URL(`../../spec/schema/${name}.schema.json`, import.meta.url), "utf8")));
}

function assertSchema(name: string, output: unknown) {
  const validate = ajv.getSchema(`urn:localats:spec:${name}`)!;
  expect(validate(output), JSON.stringify(validate.errors)).toBe(true);
}

const resolved = resolveModelPack({
  runtime: "node-cpu", jdText: "We are hiring a software engineer to build Python and Kubernetes services.",
});
if (!resolved.ok) throw new Error("Expected an available model");
const { pack, routing } = resolved;
const identity: SessionIdentity = { modelId: pack.id, modelVersion: pack.version, modelSha256: pack.manifest.sha256,
  tokenizerSha256: pack.manifest.tokenizerSha256, executionProfileId: pack.executionProfile.id, runtime: "node-cpu" };
const denied = { allowDocumentText: false }, granted = { allowDocumentText: true };
const quote = "Built a service. Contact case@example.test.";
const report: AuditReportV1 = {
  schemaVersion: "localats.audit.v1",
  model: { id: identity.modelId, version: identity.modelVersion, sha256: identity.modelSha256, backend: "onnx", runtime: identity.runtime },
  evaluationDate: "2026-12-18",
  documentDiagnostics: { resumeWords: 6, resumeTokens: 11, jdTokens: 8, windowCount: 1, coverageComplete: true, warnings: [] },
  timeline: { careerYears: 0, internshipYears: 0, confidence: "complete", intervals: [], excludedIntervals: [], diagnostics: [] },
  copyAudit: { copiedRatio: 0, copiedSpans: [], flaggedRequirementIds: [] },
  score: { matchScore: 100, verdict: "Strong Match", earnedPoints: 2, maxPoints: 2,
    requiredSupported: 1, requiredTotal: 1, preferredSupported: 0, preferredTotal: 0, mandatoryGaps: [] },
  findings: [{
    reqId: "r1", text: quote, necessity: "required", label: "supported",
    probabilities: { supported: 1, partial: 0, not_evidenced: 0, contradicted: 0 }, confidence: "high", entropy: 0,
    evidenceSpans: [{ quote, charStart: 0, charEnd: quote.length, lineNumber: 1, attentionMass: 1, source: "neural" }],
    subSkills: [], trace: { neuralLabel: "supported", rulesApplied: [], finalLabel: "supported" },
  }],
};

it("allows only summary fields, with no raw requirement, quote, or path", () => {
  const extended = { ...report, filename: "/private/resume.txt" };
  const routed = { ...routing, resumeText: quote, jobLanguage: { ...routing.jobLanguage, source: quote } };
  const summary = projectAuditSummary(extended, routed, { ...identity });
  assertSchema("tool-audit-v1", summary);
  expect(JSON.stringify(summary)).not.toMatch(/case@example|private|requirementText|evidenceSpans/);
  expect(summary.score).toMatchObject({ mandatoryGaps: 0, coverageComplete: true });
});

it("requires both disclosure conditions for a full audit and strips unknown nested fields", () => {
  expect(() => projectAuditFull(report, routing, identity, denied, { include_quotes: true }))
    .toThrow(expect.objectContaining({ code: "DISCLOSURE_DENIED" }));
  expect(() => projectAuditFull(report, routing, identity, granted))
    .toThrow(expect.objectContaining({ code: "DISCLOSURE_DENIED" }));
  const disguised = { ...report, findings: report.findings.map((row) => ({
    ...row, hiddenField: "host secret", trace: { ...row.trace, hiddenField: "host secret" },
  })) };
  const full = projectAuditFull(disguised, routing, identity, granted, { include_quotes: true });
  assertSchema("tool-audit-v1", full);
  expect(full.report).toEqual(report);
  expect(JSON.stringify(full)).not.toContain("host secret");
});

it("gates an original filename on both operator grant and the two triage flags", () => {
  const details = { candidateId: "cand_001", requirementFingerprint: "0".repeat(64), filename: "/private/resume.pdf" };
  const summary = projectTriageRow(report, details, granted, { summary_only: false });
  expect(summary).not.toHaveProperty("filename");
  expect(() => projectTriageRow(report, details, denied, { summary_only: false, redact_pii: false }))
    .toThrow(expect.objectContaining({ code: "DISCLOSURE_DENIED" }));
  const named = projectTriageRow(report, details, granted, { summary_only: false, redact_pii: false });
  expect(named.filename).toBe("resume.pdf");
  expect(JSON.stringify(named)).not.toContain("/private/");
  assertSchema("tool-triage-v1", { schemaVersion: "localats.tool.triage.v1", comparable: true, rankingSuppressed: false,
    routing, privacyApplied: false, candidates: [named], errors: [] });
});

it("projects extraction diagnostics without text or free-form warnings and discloses exact text only with a grant", () => {
  const document: ExtractedDocument = { format: "pdf", wordCount: 6, estimatedTokens: 11, ocrRequired: true,
    hiddenTextSuspected: true, uncertainLayout: false, warnings: [quote],
    prepared: { text: quote, warnings: [quote], hiddenTextDetected: true, pdfLayout: "scanned" } };
  expect(() => projectExtractResult(document, denied)).toThrow(expect.objectContaining({ code: "DISCLOSURE_DENIED" }));
  const diagnostics = projectExtractResult(document, denied, { diagnostics_only: true });
  assertSchema("tool-extract-v1", diagnostics);
  expect(JSON.stringify(diagnostics)).not.toContain("case@example");
  const full = projectExtractResult(document, granted);
  assertSchema("tool-extract-v1", full);
  expect(full).toMatchObject({ text: quote });
});

it("produces stable redactions for contact and identification data", () => {
  const text = "case@example.test, +1 (415) 555-0100; https://profiles.example.test/user; 123-45-6789. Built Python in 2026.";
  expect(redactPii(text)).toBe("[redacted email], [redacted phone]; [redacted URL] [redacted identifier]. Built Python in 2026.");
  expect(redactPii(redactPii(text))).toBe(redactPii(text));
});

it("validates safe model status and typed errors against the frozen schemas", async () => {
  const scratch = await tempDirectory();
  try {
    const fixture = packFixture();
    const store = new ModelPackStore(packConfig(scratch.path), { catalog: [fixture.pack] });
    const status = await store.inspect();
    expect(status).toMatchObject({ offlineReady: false, activeSession: null });
    assertSchema("tool-model-status-v1", status);
    assertSchema("tool-error-v1", new ToolError("FILE_LIMIT_EXCEEDED").toJSON());
  } finally { await scratch.close(); }
});
