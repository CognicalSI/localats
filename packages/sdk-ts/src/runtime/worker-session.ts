import { executionProfileId, LOCALATS_V1_EXECUTION_PROFILE as qualified } from "../catalog/default-catalog.js";
import type { AuditInput, LocalATS, SessionIdentity } from "../types.js";
import type { ReaderBackend } from "./backend.js";
import { createWithBackend } from "./client.js";
import { createBrowserBackend, prepareBrowserPack } from "./onnx-browser.js";
import { validateContextLimits } from "./onnx-reader.js";
import type { WorkerOptions } from "./onnx-worker.js";
import type { LoadedPack, Progress } from "./pack-store.js";

export function sameSessionIdentity(a: SessionIdentity, b: SessionIdentity): boolean {
  return a.modelId === b.modelId && a.modelVersion === b.modelVersion && a.modelSha256 === b.modelSha256
    && a.tokenizerSha256 === b.tokenizerSha256 && a.executionProfileId === b.executionProfileId && a.runtime === b.runtime;
}

function identityFor(pack: LoadedPack, options: WorkerOptions, runtime: string): SessionIdentity {
  const max = Math.min(pack.manifest.maxTokens, options.maxTokens ?? qualified.maxTokens, runtime === "wasm" ? 4096 : 7999);
  const window = options.windowMaxTokens ?? qualified.windowMaxTokens;
  const overlap = options.windowOverlapTokens ?? qualified.windowOverlapTokens;
  const policy = options.policy ?? qualified.policy;
  return { modelId: pack.manifest.id, modelVersion: pack.manifest.version, modelSha256: pack.manifest.sha256,
    tokenizerSha256: pack.tokenizerSha256, executionProfileId: executionProfileId(max, window, overlap, policy), runtime };
}
interface Resident {
  sdk: LocalATS;
  identity: SessionIdentity;
  loadId: number;
  requestedRuntime: string;
  pdfWorkerUrl?: string;
}
export interface WorkerLoadResult { identity: SessionIdentity; persisted: boolean }
interface WorkerBackend extends ReaderBackend {
  readonly persisted: boolean;
  getSessionIdentity(profileId: string): SessionIdentity;
}
type CreateBackend = (...parameters: Parameters<typeof createBrowserBackend>) => WorkerBackend;

/** The mailbox serializes complete audits and session switches in arrival order. */
export class WorkerSession {
  private queue = Promise.resolve();
  private resident?: Resident;
  private releaseFailed = false;

  constructor(private readonly prepare = prepareBrowserPack, private readonly create: CreateBackend = createBrowserBackend) {}

  private enqueue<T>(run: () => Promise<T>): Promise<T> {
    const result = this.queue.then(run);
    this.queue = result.then(() => undefined, () => undefined);
    return result;
  }

  load(loadId: number, options: WorkerOptions, signal: AbortSignal, progress?: Progress): Promise<WorkerLoadResult> {
    return this.enqueue(async () => {
      signal.throwIfAborted();
      if (this.releaseFailed) throw new Error("The previous model session could not be released");
      const requestedRuntime = options.runtime ?? "wasm";
      validateContextLimits(options.maxTokens ?? qualified.maxTokens, options.windowMaxTokens, options.windowOverlapTokens);
      if (options.policy !== undefined && !["strict", "balanced"].includes(options.policy)) throw new Error("Unknown LocalATS scoring policy");
      if (!["wasm", "webgpu", "auto"].includes(requestedRuntime)) throw new Error("Unknown browser model runtime");
      if (options.cacheOnly && requestedRuntime !== "wasm") throw new Error("cacheOnly requires the WASM runtime");
      const { pack, wasm } = await this.prepare(options.model, options, progress, signal);
      signal.throwIfAborted();
      const previous = this.resident;
      if (previous?.requestedRuntime === requestedRuntime && previous.pdfWorkerUrl === options.pdfWorkerUrl
        && sameSessionIdentity(previous.identity, identityFor(pack, options, previous.identity.runtime))) {
        previous.loadId = loadId;
        return { identity: previous.identity, persisted: pack.persisted };
      }

      await this.releaseResident();
      signal.throwIfAborted();
      const backend = this.create(options.model, options, progress, pack, wasm);
      const sdk = await createWithBackend(backend, { policy: options.policy, pdfWorkerUrl: options.pdfWorkerUrl, signal });
      try {
        signal.throwIfAborted();
        const runtime = backend.getInfo().runtime;
        if (runtime !== "wasm" && (runtime !== "webgpu" || requestedRuntime === "wasm")) {
          throw new Error("Unexpected browser model runtime");
        }
        const expected = identityFor(pack, options, runtime);
        const actualProfileId = executionProfileId(backend.maxTokens, backend.windowMaxTokens ?? qualified.windowMaxTokens,
          backend.windowOverlapTokens ?? qualified.windowOverlapTokens, options.policy ?? qualified.policy);
        const identity = backend.getSessionIdentity(actualProfileId);
        if (!sameSessionIdentity(expected, identity)) throw new Error("Browser model session identity mismatch");
        this.resident = { sdk, identity, loadId, requestedRuntime, pdfWorkerUrl: options.pdfWorkerUrl };
        return { identity, persisted: backend.persisted };
      } catch (error) {
        await this.release(sdk);
        throw error;
      }
    });
  }

  audit(loadId: number, input: AuditInput, identity?: SessionIdentity) {
    return this.enqueue(async () => {
      input.signal?.throwIfAborted();
      const resident = this.resident;
      if (!resident || resident.loadId !== loadId || identity && !sameSessionIdentity(resident.identity, identity)) {
        throw new Error("Requested model session is unavailable");
      }
      return resident.sdk.audit(input);
    });
  }

  private async release(sdk?: LocalATS) {
    try {
      await sdk?.dispose();
    } catch (error) {
      this.releaseFailed = true;
      throw error;
    }
  }

  private releaseResident() {
    const sdk = this.resident?.sdk;
    this.resident = undefined;
    return this.release(sdk);
  }

  dispose() { return this.enqueue(() => this.releaseResident()); }
}
