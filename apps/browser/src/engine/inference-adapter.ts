import type { AuditReportV1, EvidenceSpan, Finding as ReaderFinding, PreparedDocument, Span, Timeline } from "@cognical/localats";
import { requirementPoints } from "@cognical/localats/rules";

export interface AuditInput {
  resume: string | PreparedDocument;
  jobDescription: string;
  evaluationDate: string;
  signal?: AbortSignal;
}

export type CopyPenalty = { reason: "verbatim" | "stuffing"; span: Span };
export interface Finding extends Pick<ReaderFinding, "reqId" | "text" | "necessity" | "label" | "subSkills"> {
  evidenceSpans: (Span & Partial<Pick<EvidenceSpan, "attentionMass">> & { source?: EvidenceSpan["source"] | "rule" })[];
  trace?: ReaderFinding["trace"];
  duration?: NonNullable<ReaderFinding["duration"]> & { intervals: Timeline["intervals"] };
  copyPenalties?: CopyPenalty[];
  copyGuardApplied?: boolean;
  explanation?: string;
  sourceItem?: Span;
}
type Score = AuditReportV1["score"];
export type PreviewReport = Omit<AuditReportV1, "findings"> & {
  findings: (Omit<Finding, "trace" | "copyPenalties" | "copyGuardApplied" | "duration"> &
    { duration?: ReaderFinding["duration"] })[];
};
export interface AuditResult {
  findings: Finding[];
  coverage: {
    matchScore: number;
    strongMatch: boolean;
    earnedWeight: number;
    totalWeight: number;
    mandatoryGaps: Score["mandatoryGaps"];
    breakdown: (ReturnType<typeof requirementPoints> & Pick<Finding, "reqId" | "necessity" | "label">)[];
  };
  copied: boolean;
  stuffed: boolean;
  timeline: Timeline;
  diagnostics?: AuditReportV1["documentDiagnostics"];
  warnings: string[];
  engine: "preview" | "webgpu" | "wasm";
  model?: AuditReportV1["model"];
}

export function presentAudit({ score, findings, copyAudit, timeline, model, documentDiagnostics }: AuditReportV1 | PreviewReport): AuditResult {
  const warnings = [...(documentDiagnostics?.warnings ?? [])];
  return {
    coverage: {
      matchScore: score.matchScore, strongMatch: score.verdict === "Strong Match",
      earnedWeight: score.earnedPoints, totalWeight: score.maxPoints, mandatoryGaps: score.mandatoryGaps,
      breakdown: findings.map(({ reqId, label, necessity, text, duration }) => ({
        reqId, label, necessity, ...requirementPoints({ label, necessity, text, duration }),
      })),
    },
    findings: findings.map(({ duration, ...finding }) => {
      const flagged = copyAudit.flaggedRequirementIds.includes(finding.reqId);
      const copyPenalties = flagged ? copyAudit.copiedSpans
        .filter((span) => finding.evidenceSpans.some((e) => e.charStart < span.charEnd && e.charEnd > span.charStart))
        .map((span) => ({ reason: span.kind, span })) : [];
      return { ...finding, copyGuardApplied: flagged, copyPenalties,
        ...(duration ? { duration: { ...duration, intervals: timeline.intervals.filter(({ kind }) => kind === "work") } } : {}) };
    }),
    copied: copyAudit.copiedSpans.some(({ kind }) => kind === "verbatim"),
    stuffed: copyAudit.copiedSpans.some(({ kind }) => kind === "stuffing"),
    timeline, diagnostics: documentDiagnostics, warnings, model,
    engine: model.backend === "preview" ? "preview" : model.runtime === "webgpu" ? "webgpu" : "wasm",
  };
}

// The static site's sample and the checker can run a clearly labeled rule-based
// preview before the optional model pack is installed.
export class DeterministicPreviewAdapter {
  async evaluate(input: AuditInput) {
    const { previewAudit } = await import("./preview.js");
    return presentAudit(previewAudit(input));
  }
}
