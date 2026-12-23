import { checkCachedBrowserPack, getCachedModelManifest, openBrowserWorker, PackLoadError } from "@cognical/localats/browser";
import type { BrowserWorker } from "@cognical/localats/browser";
import { DEFAULT_PACK_CATALOG, LOCALATS_V1_EXECUTION_PROFILE } from "@cognical/localats/catalog";
import type { AvailablePack } from "@cognical/localats/catalog";
import type { Progress, SessionIdentity } from "@cognical/localats";
import type { AuditInput } from "./inference-adapter.js";

const pack = DEFAULT_PACK_CATALOG.find((item): item is AvailablePack =>
  item.status === "available" && item.capabilities.runtimes.includes("browser-wasm"))!;
const configured = import.meta.env.VITE_LOCALATS_MODEL_BASE_URL;
const baseUrl = configured || `${pack.downloadBaseUrl}/${pack.id}`;
const model = { baseUrl, manifest: pack.manifest };
const profile = LOCALATS_V1_EXECUTION_PROFILE;
export const auditWindowTokens = profile.windowMaxTokens;
/** The model file's size, which the download progress counts towards. */
export const modelBytes = pack.manifest.bytes;
let worker: BrowserWorker | undefined;
let loading: Promise<{ persisted: boolean }> | undefined;
let identity: SessionIdentity | undefined;
let durable = false;
let lastAuditEngine: "neural" | "preview" | null = null;

function runtimeOptions() {
  const wasmPaths = new URL("/runtime/1.22.0/", location.href).href;
  return {
    wasmPaths,
    wasmSha256: "71aef04959c5c1b6de461b6538e2058e306610034a85aad2742d0c7fd4533fe4",
    ...(import.meta.env.PROD ? { wasmGzipUrl: wasmPaths + "ort-wasm-simd-threaded.wasm.gz" } : {}),
  };
}

function modelNotReady() {
  return new PackLoadError("MODEL_NOT_READY", "Open Model and select Download pack.");
}

export async function disposeModelSession() {
  const current = worker;
  worker = undefined;
  identity = undefined;
  durable = false;
  loading = undefined;
  await current?.dispose().catch(() => undefined);
}

function browserWorker() {
  if (!worker) {
    const instance = openBrowserWorker({ onFatal: () => {
      if (worker === instance) void disposeModelSession();
    } });
    worker = instance;
  }
  return worker;
}

export async function modelSessionState() {
  let integrity: "verified" | "missing" | "failed";
  try {
    await checkCachedBrowserPack(model, runtimeOptions());
    integrity = "verified";
  } catch (error) {
    integrity = error instanceof PackLoadError && error.code === "MODEL_NOT_READY" ? "missing" : "failed";
  }
  const verifiedCached = integrity === "verified";
  return {
    schemaVersion: "localats.tool.model-status.v1",
    activeSession: identity ? { ...identity, runtime: "browser-wasm" } : null,
    installedModels: [{
      modelId: pack.id, modelVersion: pack.version, modelSha256: pack.manifest.sha256,
      tokenizerSha256: pack.manifest.tokenizerSha256, integrity,
    }],
    availableModels: [pack],
    plannedModels: DEFAULT_PACK_CATALOG.filter(({ status }) => status === "planned"),
    supportedLanguages: pack.languages, supportedSegments: pack.segments,
    offlineReady: verifiedCached, cacheLocationKind: "default",
    loaded: !!identity, loading: !!loading, verifiedCached,
    durable: identity ? durable : verifiedCached, neuralReady: verifiedCached && !loading,
    lastAuditEngine,
  };
}

export function extractDocument(input: File, signal?: AbortSignal) {
  return browserWorker().extract(input, signal);
}
export const modelLoaded = () => !!identity;

/** Development only: forgets the model saved on this device (its file and the caches the SDK keeps for packs), so the
 * first download can be seen again. Settings and documents are left alone. */
export async function forgetSavedModel() {
  await disposeModelSession();
  for (const name of await caches.keys()) if (name.startsWith("localats-v1-")) await caches.delete(name);
  const directory = await navigator.storage?.getDirectory?.().catch(() => undefined);
  await directory?.removeEntry(`${pack.manifest.id}-${pack.manifest.sha256}`).catch(() => undefined);
}
export function cachedModel() { return getCachedModelManifest(baseUrl, pack.manifest); }

async function startLoad(cacheOnly: boolean, signal?: AbortSignal, progress?: Progress) {
  const current = browserWorker();
  const task = (async () => {
    try {
      const result = await current.load({
        runtime: "wasm", model, cacheOnly, ...runtimeOptions(),
        maxTokens: profile.maxTokens, windowMaxTokens: profile.windowMaxTokens,
        windowOverlapTokens: profile.windowOverlapTokens, policy: profile.policy,
      }, signal, progress);
      signal?.throwIfAborted();
      identity = result.identity;
      durable = result.persisted;
      return { persisted: durable };
    } catch (error) {
      // A failed load must not leave a seemingly usable old load ID in the app.
      if (current === worker) await disposeModelSession();
      throw error;
    }
  })();
  const wait = task.finally(() => { if (loading === wait) loading = undefined; });
  loading = wait;
  return wait;
}

export async function loadModel(signal?: AbortSignal, progress?: Progress, options: { retryPersistence?: boolean } = {}) {
  signal?.throwIfAborted();
  if (loading) return loading;
  if (identity) {
    if (!options.retryPersistence) return { persisted: durable };
    await disposeModelSession();
  }
  signal?.throwIfAborted();
  return loading ?? startLoad(false, signal, progress);
}

export async function loadCachedModelOnly(signal?: AbortSignal) {
  signal?.throwIfAborted();
  // Agent calls never join an owner's network-enabled download. The worker
  // rechecks the complete cache even when it can reuse a resident session.
  if (loading || !navigator.serviceWorker?.controller) throw modelNotReady();
  return startLoad(true, signal);
}

export async function evaluateCached(input: AuditInput) {
  await loadCachedModelOnly(input.signal);
  input.signal?.throwIfAborted();
  const report = await browserWorker().audit(input);
  if (!identity || report.model.id !== identity.modelId || report.model.version !== identity.modelVersion
    || report.model.sha256 !== identity.modelSha256 || report.model.runtime !== "wasm" || report.model.backend !== "onnx") {
    throw new PackLoadError("MODEL_INTEGRITY_FAILED", "Unexpected audit model.");
  }
  lastAuditEngine = "neural";
  return report;
}

/** Audits with the loaded model. It never downloads the model and never falls back to rules: the page waits for
 * the model first (see ModelLoader), so a check only ever runs on the real model. */
export async function evaluate(input: AuditInput) {
  input.signal?.throwIfAborted();
  if (!identity) throw modelNotReady();
  const report = await browserWorker().audit(input);
  lastAuditEngine = "neural";
  return report;
}
