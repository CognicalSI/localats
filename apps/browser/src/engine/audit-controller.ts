import { PackLoadError } from "@cognical/localats/browser";
import { resolveModelPack } from "@cognical/localats/catalog";
import type { RoutingDecision } from "@cognical/localats/catalog";
import type { AuditReportV1 } from "@cognical/localats";
import type { AuditInput, PreviewReport } from "./inference-adapter.js";

export const emptyInput = { type: "object", properties: {}, additionalProperties: false } as const;
const language = "^(?:auto|[a-z]{2})$";
const slug = "^[a-z0-9]+(?:-[a-z0-9]+)*$";
const isoDate = "^[0-9]{4}-[0-9]{2}-[0-9]{2}$";
const properties = {
  resume_text: { type: "string", minLength: 1, maxLength: 200_000 },
  job_description: { type: "string", minLength: 1, maxLength: 20_000 },
  language: { type: "string", pattern: language },
  segment: { type: "string", pattern: slug },
  model: { type: "string", pattern: slug },
  allow_fallback: { type: "boolean", default: false },
  evaluation_date: { type: "string", format: "date", pattern: isoDate },
} as const;
export const auditInput = { ...emptyInput, properties, required: ["resume_text", "job_description"] };
export const handleInput = {
  ...emptyInput, properties: { audit_handle: { type: "string", minLength: 1, maxLength: 128 } }, required: ["audit_handle"],
};

const messages = {
  MODEL_NOT_READY: "Open Model and select Download pack.",
  MODEL_INTEGRITY_FAILED: "The cached model could not be verified.",
  PARSE_FAILED: "Provide valid audit input.",
  CONFLICT_HUMAN_WORK: "Finish or clear the current work before starting an agent audit.",
  ACCESS_DENIED: "The requested report is unavailable.",
  CANCELLED: "The audit was cancelled.",
  QUEUE_SATURATED: "An audit is already running.",
};
function error(code: keyof typeof messages) {
  return {
    schemaVersion: "localats.tool.error.v1" as const, code, message: messages[code],
    retryable: code === "MODEL_NOT_READY" || code === "QUEUE_SATURATED",
    ...(code === "MODEL_NOT_READY" ? { action: messages.MODEL_NOT_READY, downloadBytes: 49_875_350 } : {}),
  };
}

type AgentInput = { resume_text: string; job_description: string; evaluation_date?: string;
  language?: string; segment?: string; model?: string; allow_fallback?: boolean };

function dateIsValid(value: string): boolean {
  return new RegExp(isoDate).test(value) && !value.startsWith("0000") && Number.isFinite(Date.parse(value))
    && new Date(value).toISOString().slice(0, 10) === value;
}

function parseInput(input: unknown): AgentInput | undefined {
  if (!input || typeof input !== "object" || Array.isArray(input)) return;
  const dto = input as Partial<Record<keyof AgentInput, unknown>>;
  if (Object.keys(dto).some((key) => !Object.hasOwn(properties, key))) return;
  for (const [key, spec] of Object.entries(properties)) {
    const value = dto[key as keyof AgentInput];
    if (value === undefined && !("maxLength" in spec)) continue;
    if (spec.type === "boolean" ? typeof value !== "boolean" : typeof value !== "string") return;
    if (typeof value !== "string") continue;
    if ("maxLength" in spec && (!value.trim() || value.length > spec.maxLength)) return;
    if ("pattern" in spec && !new RegExp(spec.pattern).test(value)) return;
  }
  if (typeof dto.evaluation_date === "string" && !dateIsValid(dto.evaluation_date)) return;
  return dto as AgentInput;
}

function summary(report: AuditReportV1, routing: RoutingDecision, executionProfileId: string, auditHandle: string) {
  const { matchScore, verdict, requiredSupported, requiredTotal, preferredSupported, preferredTotal, mandatoryGaps } = report.score;
  return {
    schemaVersion: "localats.tool.audit.v1" as const, kind: "summary" as const, privacyApplied: true, auditHandle, routing,
    evaluationDate: report.evaluationDate, engine: { modelId: report.model.id, modelVersion: report.model.version, runtime: "browser-wasm", executionProfileId },
    score: {
      matchScore, verdict, requiredSupported, requiredTotal, preferredSupported, preferredTotal,
      mandatoryGaps: mandatoryGaps.length, coverageComplete: report.documentDiagnostics?.coverageComplete === true,
    },
  };
}

type View = AuditReportV1 | PreviewReport;
type Origin = "human" | "agent";
export type AuditState = "idle" | "running" | "complete" | "error";
interface AuditSnapshot {
  auditId: number;
  revision: number;
  origin: Origin;
  cancellation: AbortController;
  canonicalReport?: AuditReportV1;
  agentHandle?: string;
  routing?: RoutingDecision;
  executionProfileId?: string;
}

interface AuditPorts {
  hasHumanWork(): boolean;
  onState(state: AuditState): void;
  onReport(report: View, input: AuditInput, origin: Origin): void;
  evaluateHuman(input: AuditInput): Promise<View>;
  evaluateAgent(input: AuditInput): Promise<AuditReportV1>;
}

// Both entry points use the same revision, cancellation, and UI lifecycle.
export class AuditController {
  private revision = 0;
  private auditId = 0;
  private current?: AuditSnapshot;
  private state: AuditState = "idle";

  constructor(private readonly ports: AuditPorts) {}

  private setState(state: AuditState) {
    this.state = state;
    this.ports.onState(state);
  }

  invalidate() {
    this.current?.cancellation.abort();
    this.current = undefined;
    this.revision++;
    this.setState("idle");
  }

  retireAgentReport() {
    if (this.current?.origin === "agent") this.invalidate();
  }

  private begin(origin: Origin): AuditSnapshot {
    this.current?.cancellation.abort();
    this.current = { origin, revision: this.revision, auditId: ++this.auditId, cancellation: new AbortController() };
    this.setState("running");
    return this.current;
  }

  private async evaluate(audit: AuditSnapshot, input: AuditInput, agentSignal?: AbortSignal) {
    const signals = agentSignal ? [audit.cancellation.signal, agentSignal] : [audit.cancellation.signal];
    const signal = AbortSignal.any(signals);
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    signal.throwIfAborted();
    const fn = audit.origin === "agent" ? this.ports.evaluateAgent : this.ports.evaluateHuman;
    const result = await fn({ ...input, signal });
    signal.throwIfAborted();
    if (result.model.backend !== "preview") audit.canonicalReport = result as AuditReportV1;
    this.ports.onReport(result, input, audit.origin);
    this.setState("complete");
  }

  async runHuman(input: AuditInput) {
    const audit = this.begin("human");
    try {
      await this.evaluate(audit, input);
    } catch (failure) {
      if (this.current !== audit) return;
      this.setState("error");
      throw failure;
    }
  }

  async runAgent(input: unknown, signal?: AbortSignal) {
    if (this.ports.hasHumanWork() || this.state === "running" && this.current?.origin === "human") {
      return error("CONFLICT_HUMAN_WORK");
    }
    if (this.state === "running") return error("QUEUE_SATURATED");
    if (signal?.aborted) return error("CANCELLED");
    const parsed = parseInput(input);
    if (!parsed) return error("PARSE_FAILED");
    const audit = this.begin("agent");
    try {
      const { resume_text, job_description, evaluation_date, ...selectors } = parsed;
      const resolution = resolveModelPack({ jdText: job_description, resumeText: resume_text, ...selectors, runtime: "browser-wasm" });
      if (!resolution.ok) {
        this.setState("error");
        return { schemaVersion: "localats.tool.error.v1" as const, retryable: false, ...resolution.error };
      }
      audit.routing = resolution.routing;
      audit.executionProfileId = resolution.pack.executionProfile.id;
      await this.evaluate(audit, {
        resume: resume_text, jobDescription: job_description,
        evaluationDate: evaluation_date ?? new Date().toISOString().slice(0, 10),
      }, signal);
      if (this.current !== audit || !audit.canonicalReport || audit.canonicalReport.model.runtime !== "wasm") {
        return error(this.current !== audit ? "CANCELLED" : "MODEL_INTEGRITY_FAILED");
      }
      audit.agentHandle = crypto.randomUUID();
      return this.getCurrentReport({ audit_handle: audit.agentHandle });
    } catch (failure) {
      if (this.current !== audit || signal?.aborted) {
        if (this.current === audit) this.invalidate();
        return error("CANCELLED");
      }
      this.setState("error");
      return error(failure instanceof PackLoadError ? failure.code : "MODEL_INTEGRITY_FAILED");
    }
  }

  getCurrentReport(input: unknown) {
    const audit = this.current;
    if (!input || typeof input !== "object" || Object.keys(input).length !== 1
      || !("audit_handle" in input) || typeof input.audit_handle !== "string" || !audit
      || audit.revision !== this.revision || audit.origin !== "agent" || this.state !== "complete"
      || audit.agentHandle !== input.audit_handle || !audit.canonicalReport || !audit.routing || !audit.executionProfileId) {
      return error("ACCESS_DENIED");
    }
    return summary(audit.canonicalReport, audit.routing, audit.executionProfileId, audit.agentHandle);
  }
}
