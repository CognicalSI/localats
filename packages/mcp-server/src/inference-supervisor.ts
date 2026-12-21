import { isDeepStrictEqual } from "node:util";
import type { AuditInput, AuditReportV1, PreparedDocument, SessionIdentity } from "@cognical/localats";
import { DEFAULT_PACK_CATALOG } from "@cognical/localats/catalog";
import type { PackCatalog } from "@cognical/localats/catalog";
import { IsolatedChild } from "./child-process.js";
import type { OperatorConfig, PackStoreConfig } from "./config.js";
import { safeError, ToolError } from "./errors.js";
import { MAX_JD_CHARS, MAX_RESUME_CHARS } from "./file-broker.js";
import { ModelPackStore } from "./pack-store.js";

export const INFERENCE_LIMITS = Object.freeze({
  requestBytes: 2 * 1024 * 1024,
  responseBytes: 16 * 1024 * 1024,
  timeoutMs: 120_000,
  failureCode: "MODEL_INTEGRITY_FAILED",
} as const);

export type ScoringInput = Omit<AuditInput, "signal" | "resume"> & { resume: string | PreparedDocument };
export interface InferenceRequest {
  identity: SessionIdentity;
  input: ScoringInput;
  config: PackStoreConfig;
  catalog: PackCatalog;
  ortThreads: number;
}
export interface InferenceReply { identity: SessionIdentity; report: AuditReportV1 }

export function validateScoringInput(input: ScoringInput): void {
  const text = typeof input?.resume === "string" ? input.resume : input?.resume?.text;
  if (typeof text !== "string" || !text.trim() || typeof input.jobDescription !== "string" || !input.jobDescription.trim()
      || input.policy !== undefined && input.policy !== "strict" && input.policy !== "balanced"
      || !/^\d{4}-\d{2}-\d{2}$/.test(input.evaluationDate)
      || !Number.isFinite(Date.parse(input.evaluationDate))
      || new Date(input.evaluationDate).toISOString().slice(0, 10) !== input.evaluationDate) {
    throw new ToolError("PARSE_FAILED");
  }
  if (text.length > MAX_RESUME_CHARS || input.jobDescription.length > MAX_JD_CHARS) {
    throw new ToolError("FILE_LIMIT_EXCEEDED");
  }
}
export function validateOrtThreads(value: number) {
  if (!Number.isInteger(value) || value < 1 || value > 2_147_483_647) throw new ToolError("MODEL_INTEGRITY_FAILED");
}

export class LocalAtsEngine {
  private readonly child: IsolatedChild;
  private readonly store: ModelPackStore;
  private readonly childConfig: PackStoreConfig;
  private readonly catalog: PackCatalog;
  private readonly threads: number;
  private identity: SessionIdentity | null = null;

  constructor(config: PackStoreConfig & Pick<OperatorConfig, "ortThreads">, {
    catalog = DEFAULT_PACK_CATALOG, timeoutMs = INFERENCE_LIMITS.timeoutMs,
    worker = new URL("./inference-worker.js", import.meta.url),
  }: { catalog?: PackCatalog; timeoutMs?: number; worker?: URL } = {}) {
    validateOrtThreads(config.ortThreads);
    this.threads = config.ortThreads;
    this.catalog = structuredClone(catalog);
    this.childConfig = {
      modelDirectory: config.modelDirectory, cacheLocationKind: config.cacheLocationKind,
      offline: true, modelBaseUrl: config.modelBaseUrl,
    };
    this.store = new ModelPackStore(this.childConfig, { catalog: this.catalog });
    this.child = new IsolatedChild(worker, { ...INFERENCE_LIMITS, timeoutMs }, () => { this.identity = null; });
  }

  get activeSession(): SessionIdentity | null { return this.identity && { ...this.identity }; }
  get streamCounts() { return this.child.streamCounts; }

  async audit(packId: string, input: ScoringInput, signal?: AbortSignal): Promise<AuditReportV1> {
    validateScoringInput(input);
    const identity = this.store.expectedIdentity(packId);
    try {
      const { identity: actual, report } = await this.child.run<InferenceReply>({
        identity, input, config: this.childConfig, catalog: this.catalog, ortThreads: this.threads,
      } satisfies InferenceRequest, signal);
      if (!isDeepStrictEqual(identity, actual) || report?.model?.id !== identity.modelId
        || report.model.sha256 !== identity.modelSha256 || report.model.version !== identity.modelVersion
        || report.model.runtime !== identity.runtime) throw new ToolError("MODEL_INTEGRITY_FAILED");
      this.identity = identity;
      return report;
    } catch (error) {
      const failure = safeError(error, "MODEL_INTEGRITY_FAILED");
      // Queue rejections leave the resident session intact. A cancellation
      // that stops the child clears its identity through the exit callback.
      if (failure.code !== "QUEUE_SATURATED" && failure.code !== "CANCELLED") this.identity = null;
      throw failure;
    }
  }

  async dispose() {
    await this.child.dispose();
    this.identity = null;
  }
}
