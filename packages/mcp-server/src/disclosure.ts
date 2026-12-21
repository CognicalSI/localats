import { win32 } from "node:path";
import type { AuditReportV1, ExtractedDocument, SessionIdentity } from "@cognical/localats";
import type { LanguageAssessment, RoutingDecision } from "@cognical/localats/catalog";
import type { OperatorConfig } from "./config.js";
import { ToolError } from "./errors.js";

type DisclosureGrant = Pick<OperatorConfig, "allowDocumentText">;

function pick<T extends object, K extends keyof T>(source: T, ...keys: K[]): Pick<T, K> {
  return Object.fromEntries(keys.filter((key) => Object.hasOwn(source, key))
    .map((key) => [key, source[key]])) as Pick<T, K>;
}

export function redactPii(text: string): string {
  return text
    .replace(/\b(?:https?:\/\/|www\.)[^\s<>]+/gi, "[redacted URL]")
    .replace(/\b[A-Z0-9._%+-]{1,64}@[A-Z0-9.-]{1,253}\.[A-Z]{2,24}\b/gi, "[redacted email]")
    .replace(/\b\d{3}-\d{2}-\d{4}\b/g, "[redacted identifier]")
    .replace(/(?<![\p{L}\d])(?:\+\d{1,3}[ .-]?)?(?:\(\d{2,4}\)|\d{2,4})[ .-]?\d{3,4}[ .-]?\d{3,4}(?![\p{L}\d])/gu,
      (match) => (match.match(/\d/g)?.length ?? 0) >= 10 ? "[redacted phone]" : match);
}

function coverage(report: AuditReportV1) {
  return {
    ...pick(report.score, "matchScore", "verdict", "requiredSupported", "requiredTotal", "preferredSupported", "preferredTotal"),
    mandatoryGaps: report.score.mandatoryGaps.length,
    coverageComplete: report.documentDiagnostics.coverageComplete === true,
  };
}

function language(assessment: LanguageAssessment) {
  return { ...pick(assessment, "primary", "mixed", "confidence"), detected: [...assessment.detected] };
}

export function projectRouting(decision: RoutingDecision) {
  return {
    ...pick(decision, "routerVersion", "effectiveJobLanguage", "effectiveResumeLanguage", "targetSegment", "fallbackUsed"),
    jobLanguage: language(decision.jobLanguage),
    ...(decision.resumeLanguage && { resumeLanguage: language(decision.resumeLanguage) }),
    jobSegment: pick(decision.jobSegment, "confidence", "primary"),
    ...(decision.fallbackUsed && { warning: "This model is unbenchmarked outside its specialty." as const }),
  };
}

function auditEnvelope(decision: RoutingDecision, session: SessionIdentity) {
  return {
    schemaVersion: "localats.tool.audit.v1" as const,
    routing: projectRouting(decision),
    engine: { ...pick(session, "modelId", "modelVersion", "executionProfileId"), runtime: "node-cpu" as const },
  };
}

export function projectAuditSummary(report: AuditReportV1, routing: RoutingDecision, session: SessionIdentity) {
  return {
    ...auditEnvelope(routing, session), kind: "summary" as const, privacyApplied: true,
    evaluationDate: report.evaluationDate, score: coverage(report),
  };
}

function projectCanonicalReport(report: AuditReportV1): AuditReportV1 {
  return {
    schemaVersion: "localats.audit.v1",
    evaluationDate: report.evaluationDate,
    model: pick(report.model, "id", "version", "backend", "runtime", "sha256", "fallbackReason"),
    documentDiagnostics: {
      ...pick(report.documentDiagnostics, "resumeWords", "resumeTokens", "jdTokens", "windowCount", "jdTrimmedFromTokens",
        "scoredRequirements", "omittedRequirements", "omittedMandatoryCount", "coverageComplete", "pdfLayout", "hiddenTextDetected"),
      warnings: [...report.documentDiagnostics.warnings],
    },
    timeline: {
      ...pick(report.timeline, "careerYears", "internshipYears", "confidence"),
      intervals: report.timeline.intervals.map((row) => pick(row, "quote", "charStart", "charEnd", "startMonth", "endMonth", "kind")),
      excludedIntervals: report.timeline.excludedIntervals.map((row) =>
        pick(row, "quote", "charStart", "charEnd", "startMonth", "endMonth", "reason")),
      diagnostics: [...report.timeline.diagnostics],
    },
    copyAudit: {
      copiedRatio: report.copyAudit.copiedRatio,
      copiedSpans: report.copyAudit.copiedSpans.map((row) => pick(row, "quote", "charStart", "charEnd", "kind")),
      flaggedRequirementIds: [...report.copyAudit.flaggedRequirementIds],
    },
    score: {
      ...pick(report.score, "matchScore", "verdict", "earnedPoints", "maxPoints", "requiredSupported", "requiredTotal",
        "preferredSupported", "preferredTotal"),
      mandatoryGaps: report.score.mandatoryGaps.map((row) => pick(row, "reqId", "label", "reason")),
    },
    findings: report.findings.map((row) => ({
      ...pick(row, "reqId", "text", "necessity", "label", "confidence", "entropy"),
      probabilities: pick(row.probabilities, "supported", "partial", "not_evidenced", "contradicted"),
      evidenceSpans: row.evidenceSpans.map((span) =>
        pick(span, "quote", "charStart", "charEnd", "lineNumber", "attentionMass", "source")),
      subSkills: row.subSkills.map((skill) => pick(skill, "id", "label", "presentInWork", "presentInSkillsOnly")),
      ...(row.duration && { duration: pick(row.duration, "years", "required", "timelineConfidence") }),
      trace: { ...pick(row.trace, "neuralLabel", "finalLabel"), rulesApplied: [...row.trace.rulesApplied] },
    })),
  };
}

export function projectAuditFull(report: AuditReportV1, routing: RoutingDecision, session: SessionIdentity,
  grant: DisclosureGrant, { include_quotes }: { include_quotes?: boolean } = {}) {
  if (grant.allowDocumentText !== true || include_quotes !== true) throw new ToolError("DISCLOSURE_DENIED");
  return {
    ...auditEnvelope(routing, session), kind: "full" as const, privacyApplied: false,
    report: projectCanonicalReport(report),
  };
}

interface CandidateDetails { candidateId: string; requirementFingerprint: string; filename?: string }

export function projectTriageRow(report: AuditReportV1, details: CandidateDetails, grant: DisclosureGrant,
  { summary_only = true, redact_pii = true }: { summary_only?: boolean; redact_pii?: boolean } = {}) {
  if ((summary_only === false || redact_pii === false) && grant.allowDocumentText !== true) {
    throw new ToolError("DISCLOSURE_DENIED");
  }
  if (!/^cand_[0-9]{3}$(?!\s)/.test(details.candidateId) || !/^[a-f0-9]{64}$(?!\s)/.test(details.requirementFingerprint)) {
    throw new ToolError("PARSE_FAILED");
  }
  const filename = details.filename && win32.basename(details.filename);
  const discloseName = grant.allowDocumentText === true && summary_only === false && redact_pii === false
    && filename && filename !== "." && filename !== ".." && filename.length <= 255 && !/[\u0000-\u001f\u007f]/.test(filename);
  return {
    ...pick(details, "candidateId", "requirementFingerprint"), score: coverage(report),
    ...(discloseName && { filename }),
  };
}

export function projectExtractResult(document: ExtractedDocument, grant: DisclosureGrant,
  { diagnostics_only = false }: { diagnostics_only?: boolean } = {}) {
  if (diagnostics_only !== true && grant.allowDocumentText !== true) throw new ToolError("DISCLOSURE_DENIED");
  const { ocrRequired, hiddenTextSuspected, uncertainLayout } = document;
  // Derive public warnings from known flags. Parser diagnostics may contain
  // vendor output or source fragments, so keep the original warnings internal.
  const warnings = [];
  if (ocrRequired) warnings.push("One or more pages require OCR.");
  if (hiddenTextSuspected) warnings.push("Hidden text was detected.");
  if (uncertainLayout) warnings.push("The document reading order is uncertain.");
  return {
    schemaVersion: "localats.tool.extract.v1" as const,
    ...pick(document, "format", "wordCount", "estimatedTokens"),
    diagnostics: { ocrRequired, hiddenTextSuspected, uncertainLayout, warnings },
    ...(diagnostics_only !== true && { text: document.prepared.text }),
  };
}
