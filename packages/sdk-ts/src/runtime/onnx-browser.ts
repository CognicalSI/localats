import { Gunzip } from "fflate";
import { LOCALATS_V1_EXECUTION_PROFILE } from "../catalog/default-catalog.js";
import { cacheWasm, integrityFailed, loadPack, modelNotReady, readCachedWasm, requireBrowserCacheController, sha256 } from "./pack-store.js";
import { OnnxReader, runReader } from "./onnx-reader.js";
import type { Ort, OrtSession, SessionOptions } from "./onnx-reader.js";
import type { ByteLevelBpeTokenizer } from "../tokenizer/bpe-tokenizer.js";
import type { LoadedPack, PackSource, Progress } from "./pack-store.js";

export type BrowserRuntime = "auto" | "webgpu" | "wasm";
export interface BrowserOptions {
  runtime?: BrowserRuntime;
  maxTokens?: number;
  windowMaxTokens?: number;
  windowOverlapTokens?: number;
  wasmPaths?: string | { wasm?: string; mjs?: string };
  wasmBinary?: ArrayBuffer;
  wasmGzipUrl?: string;
  wasmSha256?: string;
  cacheOnly?: boolean;
}
export type BrowserCacheOptions = Pick<BrowserOptions, "wasmPaths" | "wasmGzipUrl" | "wasmSha256">;
interface CachedWasmRuntime { binary: ArrayBuffer; mjs: string }

export async function openBrowserSession(ort: Ort, bytes: Uint8Array, tokenizer: ByteLevelBpeTokenizer,
  runtime: BrowserRuntime = "wasm", signal?: AbortSignal): Promise<SessionOptions> {
  let fallbackReason: string | undefined;
  signal?.throwIfAborted();
  if (runtime !== "wasm") {
    let session: OrtSession | undefined;
    try {
      session = await ort.InferenceSession.create(bytes, { executionProviders: ["webgpu"] });
      signal?.throwIfAborted();
      const { clsId, sepId } = tokenizer;
      const id = tokenizer.encode("test")[0] ?? tokenizer.unkTokenId;
      await runReader(ort, session, { inputIds: [clsId, id, id, sepId, id, id, id, sepId],
        resumeStart: 4, membership: [[0, 0.5, 0.5, 0, 0, 0, 0, 0]] });
      signal?.throwIfAborted();
      return { runtime: "webgpu", ort, session };
    } catch (error) {
      await session?.release().catch(() => undefined);
      signal?.throwIfAborted();
      fallbackReason = `WebGPU startup failed: ${error instanceof Error ? error.message : String(error)}`;
    }
  }
  const session = await ort.InferenceSession.create(bytes, { executionProviders: ["wasm"] });
  return { runtime: "wasm", fallbackReason, ort, session };
}

const MAX_WASM_BYTES = 64 * 1024 * 1024;

function checkWasm(bytes: ArrayBuffer) {
  const data = new Uint8Array(bytes, 0, Math.min(bytes.byteLength, 8));
  if (bytes.byteLength > MAX_WASM_BYTES || data.length !== 8
      || ![0, 0x61, 0x73, 0x6d, 1, 0, 0, 0].every((value, index) => data[index] === value)) {
    throw integrityFailed("Invalid WASM runtime binary");
  }
  return bytes;
}

function decodeWasm(body: Uint8Array): ArrayBuffer {
  if (body[0] !== 0x1f || body[1] !== 0x8b) return checkWasm(body.slice().buffer);
  const chunks: Uint8Array[] = [];
  let size = 0;
  const stream = new Gunzip((chunk) => {
    size += chunk.length;
    if (size > MAX_WASM_BYTES) throw integrityFailed("WASM runtime exceeds its size limit");
    chunks.push(chunk);
  });
  for (let i = 0; i < body.length; i += 4096) stream.push(body.subarray(i, i + 4096), i + 4096 >= body.length);
  const result = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { result.set(chunk, offset); offset += chunk.length; }
  return checkWasm(result.buffer);
}

function runtimeUrl({ wasmGzipUrl, wasmPaths, runtime }: BrowserOptions) {
  const path = wasmGzipUrl ?? (typeof wasmPaths === "string"
    ? wasmPaths + (runtime === "auto" || runtime === "webgpu" ? "ort-wasm-simd-threaded.jsep.wasm" : "ort-wasm-simd-threaded.wasm")
    : wasmPaths?.wasm);
  return path && new URL(path, globalThis.location?.href).href;
}

async function loadCachedWasmRuntime(options: BrowserCacheOptions, signal?: AbortSignal): Promise<CachedWasmRuntime> {
  const address = runtimeUrl(options);
  if (!address) throw modelNotReady();
  signal?.throwIfAborted();
  const binary = checkWasm(await readCachedWasm(address, options.wasmSha256));

  const { wasmPaths } = options;
  const factoryName = "ort-wasm-simd-threaded.mjs";
  const factoryPath = typeof wasmPaths === "string" ? wasmPaths + factoryName : wasmPaths?.mjs;
  const mjs = factoryPath ? new URL(factoryPath, globalThis.location?.href) : new URL(factoryName, address);
  // ORT imports the factory as a JS module. The app's service worker must
  // precache and serve this exact URL even when the WASM binary is supplied.
  if (mjs.origin !== globalThis.location?.origin || mjs.username || mjs.password || mjs.hash) throw modelNotReady();
  const factory = await globalThis.caches?.match(mjs.href).catch(() => undefined);
  if (!factory) throw modelNotReady();
  if (!factory.ok || !/^(?:text|application)\/(?:javascript|ecmascript)(?:\s*;|$)/i.test(factory.headers.get("Content-Type") ?? "")) {
    throw integrityFailed("Invalid cached WASM factory module response");
  }
  signal?.throwIfAborted();
  return { binary, mjs: mjs.href };
}

export async function prepareBrowserPack(model: PackSource, options: BrowserOptions, progress?: Progress, signal?: AbortSignal) {
  const wasm = options.cacheOnly ? await loadCachedWasmRuntime(options, signal) : undefined;
  return { pack: await loadPack(model, progress, signal, options.cacheOnly), wasm };
}

/** Read-only readiness check for the same assets required by a cache-only WASM session. */
export async function checkCachedBrowserPack(model: PackSource, options: BrowserCacheOptions, signal?: AbortSignal) {
  signal?.throwIfAborted();
  requireBrowserCacheController();
  const { pack } = await prepareBrowserPack(model, { ...options, cacheOnly: true }, undefined, signal);
  return pack.manifest;
}

async function loadRuntimeBinary(options: BrowserOptions, signal?: AbortSignal) {
  const address = runtimeUrl(options);
  signal?.throwIfAborted();
  if (options.wasmBinary) {
    const verified = checkWasm(options.wasmBinary);
    if (address) await cacheWasm(address, verified, options.wasmSha256);
    else if (options.wasmSha256 && await sha256(verified) !== options.wasmSha256) {
      throw integrityFailed("WASM SHA-256 mismatch");
    }
    return verified;
  }
  if (!address) return undefined;
  try {
    return checkWasm(await readCachedWasm(address, options.wasmSha256));
  } catch {
    signal?.throwIfAborted();
  }
  const response = await fetch(address, { credentials: "omit", redirect: "error", signal });
  if (!response.ok || !response.body) throw new Error(`WASM runtime request failed (${response.status})`);
  const stream = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await stream.read();
      if (done) break;
      size += value.length;
      if (size > MAX_WASM_BYTES) throw integrityFailed("WASM download exceeds its size limit");
      chunks.push(value);
    }
  } finally {
    await stream.cancel().catch(() => undefined);
  }
  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.length; }
  const binary = decodeWasm(body);
  await cacheWasm(address, binary, options.wasmSha256);
  return binary;
}

export function createBrowserBackend(model: PackSource, {
  maxTokens = LOCALATS_V1_EXECUTION_PROFILE.maxTokens,
  windowMaxTokens = LOCALATS_V1_EXECUTION_PROFILE.windowMaxTokens,
  windowOverlapTokens = LOCALATS_V1_EXECUTION_PROFILE.windowOverlapTokens,
  runtime = "wasm", cacheOnly = false, wasmPaths, wasmBinary, wasmGzipUrl, wasmSha256,
}: BrowserOptions = {}, progress?: Progress, pack?: LoadedPack, verifiedWasm?: CachedWasmRuntime) {
  if (cacheOnly && runtime !== "wasm") throw new Error("cacheOnly requires the WASM runtime");
  return new OnnxReader(model, async (bytes, tokenizer, signal) => {
    const usesWebGpu = runtime === "webgpu" || runtime === "auto";
    let cached = verifiedWasm;
    if (cacheOnly && !cached) {
      requireBrowserCacheController();
      cached = await loadCachedWasmRuntime({ wasmPaths, wasmGzipUrl, wasmSha256 }, signal);
    }
    const binary = cached?.binary ?? await loadRuntimeBinary({ runtime, wasmPaths, wasmBinary, wasmGzipUrl, wasmSha256 }, signal);
    wasmBinary = undefined;
    verifiedWasm = undefined;
    signal?.throwIfAborted();
    const ort = usesWebGpu
      ? await import("onnxruntime-web/webgpu")
      : await import("onnxruntime-web/wasm");
    ort.env.wasm.numThreads = !cacheOnly && globalThis.crossOriginIsolated
      ? Math.min(8, navigator.hardwareConcurrency || 1) : 1;
    ort.env.wasm.proxy = false;
    ort.env.wasm.wasmPaths = cached ? { mjs: cached.mjs } : wasmPaths;
    ort.env.wasm.wasmBinary = binary;
    try {
      return await openBrowserSession(ort as unknown as Ort, bytes, tokenizer, runtime, signal);
    } finally {
      if (ort.env.wasm.wasmBinary === binary) ort.env.wasm.wasmBinary = undefined;
    }
  }, progress, maxTokens, windowMaxTokens, windowOverlapTokens, cacheOnly, pack);
}
