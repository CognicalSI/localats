import type { AuditInput, AuditReportV1, DocumentInput, LocalATS, PreparedDocument, SessionIdentity } from "../types.js";
import type { BrowserLocalOptions } from "../index.js";
import { executionProfileId, LOCALATS_V1_EXECUTION_PROFILE as qualified } from "../catalog/default-catalog.js";
import { PackLoadError, requireBrowserCacheController } from "./pack-store.js";
import type { Progress } from "./pack-store.js";
import type { WorkerLoadResult } from "./worker-session.js";

export type WorkerOptions = Omit<BrowserLocalOptions, "worker" | "onProgress" | "signal">;
export type Request =
  | { id: number; action: "create"; options: WorkerOptions }
  | { id: number; action: "audit"; loadId: number; identity?: SessionIdentity; input: Omit<AuditInput, "signal"> }
  | { id: number; action: "extract"; input: DocumentInput }
  | { id: number; action: "abort" };
export type Reply =
  | { id: number; progress: [number, number] }
  | { id: number; result: AuditReportV1 | PreparedDocument | WorkerLoadResult | undefined }
  | { id: number; error: string; name: string; code?: PackLoadError["code"] };
type Pending = { resolve: (report: AuditReportV1 | PreparedDocument | WorkerLoadResult | undefined) => void; reject: (error: unknown) => void; progress?: Progress };

export interface BrowserWorker extends LocalATS {
  load(options: WorkerOptions, signal?: AbortSignal, progress?: Progress): Promise<WorkerLoadResult>;
  audit(input: AuditInput & { sessionIdentity?: SessionIdentity }): Promise<AuditReportV1>;
  extract(input: DocumentInput, signal?: AbortSignal): Promise<PreparedDocument>;
}
export interface WorkerOpenOptions { onFatal?: (error: Error) => void }

function matchesRequestedSession(actual: SessionIdentity | undefined, options: WorkerOptions) {
  const hash = /^[0-9a-f]{64}$/;
  if (!actual || !hash.test(actual.modelSha256) || !hash.test(actual.tokenizerSha256)
    || !["wasm", "webgpu"].includes(actual.runtime) || !actual.executionProfileId) return false;
  const requestedRuntime = options.runtime ?? "wasm";
  if ((requestedRuntime === "wasm" || options.cacheOnly) && actual.runtime !== "wasm") return false;
  const { manifest } = options.model;
  if (!manifest) return true;
  const max = Math.min(manifest.maxTokens, options.maxTokens ?? qualified.maxTokens, actual.runtime === "wasm" ? 4096 : 7999);
  const profile = executionProfileId(max, options.windowMaxTokens ?? qualified.windowMaxTokens,
    options.windowOverlapTokens ?? qualified.windowOverlapTokens, options.policy ?? qualified.policy);
  return actual.modelId === manifest.id && actual.modelVersion === manifest.version && actual.modelSha256 === manifest.sha256
    && (manifest.tokenizerSha256 === undefined || actual.tokenizerSha256 === manifest.tokenizerSha256)
    && actual.executionProfileId === profile;
}

export function openBrowserWorker(openOptions: WorkerOpenOptions = {}): BrowserWorker {
  const worker = new Worker(new URL("../worker.js", import.meta.url), { type: "module", name: "localats-v1" });
  let nextId = 0;
  let loadId: number | undefined;
  let confirmedIdentity: SessionIdentity | undefined;
  let disposed = false;
  const pending = new Map<number, Pending>();
  const stop = (reason: unknown) => {
    if (disposed) return;
    disposed = true;
    worker.terminate();
    const error = reason instanceof Error ? reason : new Error(String(reason));
    for (const job of pending.values()) job.reject(reason);
    pending.clear();
    try { openOptions.onFatal?.(error); } catch { /* host cleanup must not throw */ }
  };
  worker.onmessage = ({ data }: MessageEvent<Reply>) => {
    const job = pending.get(data.id);
    if (!job) return;
    if ("progress" in data) {
      try { job.progress?.(...data.progress); } catch (error) { stop(error); }
    } else if ("error" in data) {
      const error = data.code ? new PackLoadError(data.code, data.error) : new Error(data.error);
      error.name = data.name;
      job.reject(error);
    } else job.resolve(data.result);
  };
  worker.onerror = (event) => stop(new Error(event.message || "LocalATS worker failed"));
  worker.onmessageerror = () => stop(new Error("Invalid LocalATS worker message"));
  const cleanup = new Map<number, () => void>();
  function call(request: Request, signal?: AbortSignal, progress?: Progress): Promise<AuditReportV1 | PreparedDocument | WorkerLoadResult | undefined> {
    return new Promise<AuditReportV1 | PreparedDocument | WorkerLoadResult | undefined>((resolve, reject) => {
      signal?.throwIfAborted();
      if (disposed) throw new Error("LocalATS worker is disposed");
      const cancel = () => {
        try { worker.postMessage({ action: "abort", id: request.id } satisfies Request); } catch { /* worker already stopped */ }
        pending.delete(request.id);
        cleanup.get(request.id)?.();
        cleanup.delete(request.id);
        reject(signal?.reason);
      };
      signal?.addEventListener("abort", cancel, { once: true });
      pending.set(request.id, { resolve, reject, progress });
      try { worker.postMessage(request); } catch (error) { pending.delete(request.id); reject(error); }
      cleanup.set(request.id, () => signal?.removeEventListener("abort", cancel));
    }).finally(() => {
      pending.delete(request.id);
      cleanup.get(request.id)?.();
      cleanup.delete(request.id);
    });
  }
  return {
    async load(options, signal, progress) {
      const id = nextId++;
      loadId = id;
      confirmedIdentity = undefined;
      // Chrome exposes the service-worker controller to the owner page, while
      // the dedicated inference worker inherits control without this API.
      signal?.throwIfAborted();
      if (options.cacheOnly) requireBrowserCacheController();
      const result = await call({ id, action: "create", options }, signal, progress);
      const actual = result && "identity" in result ? result.identity : undefined;
      if (!matchesRequestedSession(actual, options)) {
        stop(new Error("Invalid browser model session identity"));
        throw new Error("Invalid browser model session identity");
      }
      if (loadId === id) confirmedIdentity = actual;
      return result as WorkerLoadResult;
    },
    async extract(input, signal) {
      return await call({ id: nextId++, action: "extract", input }, signal) as PreparedDocument;
    },
    async audit({ signal, sessionIdentity, ...input }) {
      if (loadId === undefined) throw new Error("Load the LocalATS reader first");
      return await call({ id: nextId++, action: "audit", loadId,
        identity: sessionIdentity ?? confirmedIdentity, input }, signal) as AuditReportV1;
    },
    async dispose() { stop(new DOMException("LocalATS worker disposed", "AbortError")); },
  };
}

export async function createWorkerATS(options: WorkerOptions, signal?: AbortSignal, progress?: Progress): Promise<LocalATS> {
  signal?.throwIfAborted();
  const worker = openBrowserWorker();
  try {
    await worker.load(options, signal, progress);
    return worker;
  } catch (error) {
    await worker.dispose();
    throw error;
  }
}
