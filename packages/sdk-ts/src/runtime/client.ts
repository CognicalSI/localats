import { audit } from "../inference/pipeline.js";
import type { AuditInput, LocalATS, Policy } from "../types.js";
import type { ReaderBackend } from "./backend.js";
import type { IngestOptions } from "../ingest/index.js";

export interface CommonOptions extends IngestOptions { policy?: Policy; signal?: AbortSignal }

export async function createWithBackend(backend: ReaderBackend, { policy, signal, pdfWorkerUrl }: CommonOptions = {}): Promise<LocalATS> {
  if (policy !== undefined && policy !== "strict" && policy !== "balanced") {
    throw new Error("Unknown LocalATS scoring policy");
  }
  try {
    signal?.throwIfAborted();
    await backend.load(signal);
    signal?.throwIfAborted();
  } catch (error) {
    await backend.dispose().catch(() => undefined);
    throw error;
  }
  let queue: Promise<void> = Promise.resolve();
  let disposal: Promise<void> | undefined;
  return {
    audit(input: AuditInput) {
      if (disposal) return Promise.reject(new Error("LocalATS is disposed"));
      const result = queue.then(() => audit(backend, input, input.policy === undefined ? policy : input.policy, { pdfWorkerUrl }));
      queue = result.then(() => undefined, () => undefined);
      return result;
    },
    dispose() {
      disposal ??= queue.then(() => backend.dispose());
      return disposal;
    },
  };
}
