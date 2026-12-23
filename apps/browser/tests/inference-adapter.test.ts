import { describe, expect, it } from "vitest";
import type { AuditReportV1, Finding } from "@cognical/localats";
import { DeterministicPreviewAdapter, presentAudit } from "../src/engine/inference-adapter";

const date = "2026-12-18";
const preview = (resume: string, jobDescription: string) =>
  new DeterministicPreviewAdapter().evaluate({ resume, jobDescription, evaluationDate: date });

describe("LocalATS web audit presentation", () => {
  it("keeps one weighted item for a multi-skill bullet", async () => {
    const result = await preview("Engineer | 2018 - 2018\nBuilt Redis and PostgreSQL.",
      "Required:\n- PostgreSQL and Redis\nPreferred:\n- Terraform");
    expect(result.coverage.totalWeight).toBe(3);
    expect(result.findings[0].subSkills.map(({ label }) => label)).toEqual(["PostgreSQL", "Redis"]);
    expect(result.timeline.careerYears).toBe(1);
  });

  it("keeps bootcamp evidence below production support", async () => {
    const result = await preview("Bootcamp graduate. Deployed a Kubernetes practice cluster.", "Required: Production Kubernetes");
    expect(result.findings[0].label).toBe("partial");
    expect(result.findings[0].trace).toBeUndefined();
    expect(result.findings[0].evidenceSpans.map((span) => span.source)).toEqual(["rule"]);
    expect(result.coverage.strongMatch).toBe(false);
  });

  it("displays a canonical report without changing its score or evidence", () => {
    const finding: Finding = {
      reqId: "r1", text: "Three or more years", necessity: "required", label: "partial",
      probabilities: { supported: 0.9, partial: 0.05, not_evidenced: 0.04, contradicted: 0.01 },
      confidence: "high", entropy: 0.2, evidenceSpans: [
        { quote: "Supported production systems", charStart: 0, charEnd: 28, lineNumber: 1, attentionMass: 0.5, source: "neural" },
        { quote: "Maintained SQL", charStart: 29, charEnd: 43, lineNumber: 2, attentionMass: 0.3, source: "neural" },
      ],
      subSkills: [], duration: { years: 2, required: 3, timelineConfidence: "complete" },
      trace: { neuralLabel: "supported", rulesApplied: ["tenure_shortfall"], finalLabel: "partial" },
    };
    const report: AuditReportV1 = {
      schemaVersion: "localats.audit.v1", model: { id: "localats-v1-32m-tech-en", version: "1.0.0", backend: "onnx",
        runtime: "wasm", fallbackReason: "WebGPU unavailable", sha256: "a".repeat(64) },
      evaluationDate: date, timeline: { careerYears: 2, internshipYears: 1, confidence: "complete",
        intervals: [], excludedIntervals: [], diagnostics: [] },
      documentDiagnostics: { resumeWords: 4, resumeTokens: 10, jdTokens: 6, windowCount: 1, warnings: [] },
      copyAudit: { copiedRatio: 0, copiedSpans: [], flaggedRequirementIds: [] },
      score: { matchScore: 0, verdict: "Not Strong Match", earnedPoints: 0, maxPoints: 2,
        requiredSupported: 0, requiredTotal: 1, preferredSupported: 0, preferredTotal: 0,
        mandatoryGaps: [{ reqId: "r1", label: "partial", reason: "duration_threshold" }] },
      findings: [finding],
    };
    const view = presentAudit(report);
    expect(view.model?.fallbackReason).toBe("WebGPU unavailable");
    expect(view.coverage.matchScore).toBe(0);
    expect(view.coverage.breakdown[0].earned).toBe(0);
    expect(view.findings[0].trace).toEqual(finding.trace);
    expect(view.findings[0].evidenceSpans).toEqual(finding.evidenceSpans);
    expect(view.timeline.internshipYears).toBe(1);
  });

  it("surfaces document warnings in the presented audit result", () => {
    const report: AuditReportV1 = {
      schemaVersion: "localats.audit.v1",
      model: { id: "localats-v1-preview", version: "1.0.0", backend: "preview", runtime: "preview", sha256: "0".repeat(64) },
      evaluationDate: date,
      documentDiagnostics: { resumeWords: 1, resumeTokens: 0, jdTokens: 0, windowCount: 0,
        warnings: ["jd_trimmed", "requirements_outside_model_context", "hidden_text_detected"] },
      timeline: { careerYears: 0, internshipYears: 0, confidence: "partial", intervals: [], excludedIntervals: [], diagnostics: [] },
      copyAudit: { copiedRatio: 0, copiedSpans: [], flaggedRequirementIds: [] },
      score: { matchScore: 0, verdict: "Not Strong Match", earnedPoints: 0, maxPoints: 0,
        requiredSupported: 0, requiredTotal: 0, preferredSupported: 0, preferredTotal: 0, mandatoryGaps: [] },
      findings: [],
    };
    expect(presentAudit(report).warnings).toEqual(["jd_trimmed", "requirements_outside_model_context", "hidden_text_detected"]);
  });

  it("never awards a strong match for skills-only, denied, undated, or unrelated-career previews", async () => {
    const skillsOnly = await preview("Skills: Python", "Required:\n- Python");
    expect(skillsOnly.findings[0].label).toBe("partial");
    expect(skillsOnly.coverage.strongMatch).toBe(false);

    const denial = await preview("No experience with Python.", "Required:\n- Python");
    expect(denial.findings[0].label).toBe("contradicted");
    expect(denial.coverage.strongMatch).toBe(false);

    const undated = await preview("Work Experience\nBuilt Python services.", "Required:\n- Python");
    expect(undated.coverage.strongMatch).toBe(false);

    const unrelated = await preview("Cashier | 2010 - 2020\nHandled customer payments.",
      "Required:\n- 8 years of production experience with Pulsar");
    expect(unrelated.findings[0].label).not.toBe("supported");
    expect(unrelated.coverage.matchScore).toBeLessThan(100);
    expect(unrelated.coverage.strongMatch).toBe(false);
  });
});
