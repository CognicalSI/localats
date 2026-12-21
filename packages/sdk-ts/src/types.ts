export const LABELS = ["supported", "partial", "not_evidenced", "contradicted"] as const;
export type Label = typeof LABELS[number];
export type Necessity = "required" | "preferred";
export type Confidence = "high" | "medium" | "low";
export type TimelineConfidence = "complete" | "partial" | "ambiguous";
export type Policy = "strict" | "balanced";
export interface Span { quote: string; charStart: number; charEnd: number }
export interface EvidenceSpan extends Span {
  lineNumber: number;
  attentionMass: number;
  source: "neural" | "explicit_denial";
}
export interface Skill {
  id: string;
  label: string;
  presentInWork: boolean;
  presentInSkillsOnly: boolean;
}
export interface Requirement extends Span {
  reqId: string;
  necessity: Necessity;
  subSkills: Pick<Skill, "id" | "label">[];
}
export interface Interval extends Span { startMonth: number; endMonth: number }
export interface Timeline {
  careerYears: number;
  internshipYears: number;
  confidence: TimelineConfidence;
  intervals: (Interval & { kind: "work" | "internship" })[];
  excludedIntervals: (Interval & { reason: "education" | "certification" | "non_work" })[];
  diagnostics: string[];
}
export interface CopyAudit {
  copiedRatio: number;
  copiedSpans: (Span & { kind: "verbatim" | "stuffing" })[];
  flaggedRequirementIds: string[];
}
export interface Duration { years: number; required: number; timelineConfidence: TimelineConfidence }
export interface Finding {
  reqId: string;
  text: string;
  necessity: Necessity;
  label: Label;
  probabilities: Record<Label, number>;
  confidence: Confidence;
  entropy: number;
  evidenceSpans: EvidenceSpan[];
  subSkills: Skill[];
  duration?: Duration;
  trace: { neuralLabel: Label; rulesApplied: string[]; finalLabel: Label };
}
export interface Score {
  matchScore: number;
  verdict: "Strong Match" | "Not Strong Match";
  earnedPoints: number;
  maxPoints: number;
  requiredSupported: number;
  requiredTotal: number;
  preferredSupported: number;
  preferredTotal: number;
  mandatoryGaps: { reqId: string; label: Label; reason: string }[];
}
export interface ModelInfo {
  id: string; version: string; backend: string; runtime: string; sha256: string; fallbackReason?: string;
}
export interface SessionIdentity {
  modelId: string;
  modelVersion: string;
  modelSha256: string;
  tokenizerSha256: string;
  executionProfileId: string;
  runtime: string;
}
export interface ModelManifest {
  schemaVersion: "localats.model.v1";
  id: string;
  version: string;
  filename: string;
  bytes: number;
  sha256: string;
  tokenizerSha256?: string;
  maxTokens: number;
  windowMaxTokens?: number;
  windowOverlapTokens?: number;
  reduce_range?: boolean;
  calibration: { temperature: number; classBias: [number, number, number, number] };
}
export interface DocumentDiagnostics {
  resumeWords: number;
  resumeTokens: number;
  jdTokens: number;
  windowCount: number;
  jdTrimmedFromTokens?: number;
  scoredRequirements?: number;
  omittedRequirements?: number;
  omittedMandatoryCount?: number;
  coverageComplete?: boolean;
  pdfLayout?: "single-column" | "two-column" | "table-grid" | "scanned";
  hiddenTextDetected?: boolean;
  warnings: string[];
}
export interface AuditReportV1 {
  schemaVersion: "localats.audit.v1";
  model: ModelInfo;
  evaluationDate: string;
  documentDiagnostics: DocumentDiagnostics;
  timeline: Timeline;
  copyAudit: CopyAudit;
  score: Score;
  findings: Finding[];
}
export interface PreparedDocument {
  text: string;
  warnings: string[];
  pdfLayout?: DocumentDiagnostics["pdfLayout"];
  hiddenTextDetected?: boolean;
  uncertainLayout?: boolean;
}
export type DocumentInput = string | Blob | ArrayBuffer | Uint8Array | PreparedDocument;
export interface AuditInput {
  resume: DocumentInput;
  jobDescription: string;
  evaluationDate: string;
  policy?: Policy;
  signal?: AbortSignal;
}
export interface LocalATS {
  audit(input: AuditInput): Promise<AuditReportV1>;
  dispose(): Promise<void>;
}
