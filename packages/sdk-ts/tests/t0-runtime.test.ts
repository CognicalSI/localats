import { afterEach, expect, it, vi } from "vitest";
import { createLocalATS, DEFAULT_PACK_CATALOG } from "../src/index.js";
import { checkCachedBrowserPack } from "../src/browser.js";
import { createLocalATS as createNodeATS } from "../src/node.js";
import { createBrowserBackend, prepareBrowserPack } from "../src/runtime/onnx-browser.js";
import { cacheWasm, loadPack, sha256 } from "../src/runtime/pack-store.js";
import { runReader } from "../src/runtime/onnx-reader.js";
import type { ModelManifest } from "../src/index.js";
import type { Ort, OrtSession } from "../src/runtime/onnx-reader.js";

afterEach(() => vi.unstubAllGlobals());

const tokenizerBytes = new TextEncoder().encode(JSON.stringify({ model: { type: "BPE", vocab: {} } }));
const weights = Uint8Array.of(1, 2, 3);
const wasm = Uint8Array.of(0, 0x61, 0x73, 0x6d, 1, 0, 0, 0);
const baseUrl = "https://offline.test/model";
const wasmUrl = baseUrl + "/runtime.wasm";
const factoryName = "ort-wasm-simd-threaded.mjs";
const runtimePrefix = "/runtime/1.22.0/";
const factoryUrl = new URL(runtimePrefix + factoryName, baseUrl).href;
const runtimeOptions = { wasmPaths: runtimePrefix, wasmGzipUrl: wasmUrl };

const ort = vi.hoisted(() => ({ env: { wasm: {} as Record<string, unknown> }, create: vi.fn() }));
vi.mock("onnxruntime-web/wasm", () => ({ env: ort.env, InferenceSession: { create: ort.create } }));

async function cacheFixture() {
  const pack = DEFAULT_PACK_CATALOG[0];
  if (pack.status !== "available") throw new Error("Missing fixture pack");
  const manifest: ModelManifest = { ...pack.manifest, bytes: weights.byteLength,
    sha256: await sha256(weights.buffer), tokenizerSha256: await sha256(tokenizerBytes.buffer) };
  const records = new Map<string, Response>();
  const writes = vi.fn();
  const cache = { match: async (key: string) => records.get(key)?.clone(),
    put: async (key: string, response: Response) => { writes(); records.set(key, response.clone()); } };
  const fetch = vi.fn(async (url: string) => new Response(url.endsWith("tokenizer.json") ? tokenizerBytes : weights));
  vi.stubGlobal("fetch", fetch);
  vi.stubGlobal("caches", { open: async () => cache, match: cache.match });
  vi.stubGlobal("location", new URL("/assets/probe-worker.js", baseUrl));
  vi.stubGlobal("navigator", { serviceWorker: { controller: {} } });
  await loadPack({ baseUrl, manifest });
  await cacheWasm(wasmUrl, wasm.buffer);
  records.set(factoryUrl, new Response("export default () => {}", { headers: { "Content-Type": "text/javascript" } }));
  writes.mockClear();
  fetch.mockClear();
  return { manifest, records, fetch, writes,
    assetKeys: { manifest: baseUrl + "/model_manifest.json", tokenizer: baseUrl + "/tokenizer.json",
      weights: `${baseUrl}/${manifest.id}-${manifest.sha256}`, wasm: wasmUrl, factory: factoryUrl } };
}

it("uses all four cached assets without network or writes while online", async () => {
  const { manifest, fetch, writes } = await cacheFixture();
  const result = await prepareBrowserPack({ baseUrl, manifest }, { cacheOnly: true, ...runtimeOptions });
  expect(result.pack.bytes).toEqual(weights);
  expect(result.pack.persisted).toBe(true);
  expect(result.wasm).toEqual({ binary: wasm.buffer, mjs: factoryUrl });
  await expect(checkCachedBrowserPack({ baseUrl, manifest }, runtimeOptions)).resolves.toEqual(manifest);
  expect(fetch).not.toHaveBeenCalled();
  expect(writes).not.toHaveBeenCalled();
});

for (const asset of ["manifest", "tokenizer", "weights", "wasm", "factory"] as const) {
  it(`returns MODEL_NOT_READY when the cached ${asset} is missing`, async () => {
    const { manifest, records, assetKeys, fetch, writes } = await cacheFixture();
    records.delete(assetKeys[asset]);
    await expect(checkCachedBrowserPack({ baseUrl, manifest }, runtimeOptions))
      .rejects.toMatchObject({ code: "MODEL_NOT_READY" });
    expect(fetch).not.toHaveBeenCalled();
    expect(writes).not.toHaveBeenCalled();
  });

  it(`returns MODEL_INTEGRITY_FAILED when the cached ${asset} is altered`, async () => {
    const { manifest, records, assetKeys, fetch, writes } = await cacheFixture();
    records.set(assetKeys[asset], new Response(asset === "manifest" ? JSON.stringify({ ...manifest, version: "1.0.0" }) : "altered"));
    await expect(checkCachedBrowserPack({ baseUrl, manifest }, runtimeOptions))
      .rejects.toMatchObject({ code: "MODEL_INTEGRITY_FAILED" });
    expect(fetch).not.toHaveBeenCalled();
    expect(writes).not.toHaveBeenCalled();
  });
}

it.each([
  [runtimePrefix, factoryUrl],
  [{ mjs: runtimePrefix + factoryName }, factoryUrl],
  [undefined, new URL(factoryName, wasmUrl).href],
] as const)("passes the precached factory URL and binary to ORT in cache-only mode (%j)", async (wasmPaths, mjs) => {
  const { manifest, records, fetch, writes } = await cacheFixture();
  records.set(mjs, records.get(factoryUrl)!.clone());
  const release = vi.fn().mockResolvedValue(undefined);
  ort.create.mockReset().mockImplementation(async () => {
    expect(ort.env.wasm).toMatchObject({ wasmPaths: { mjs }, wasmBinary: wasm.buffer, numThreads: 1, proxy: false });
    return { release };
  });
  const backend = createBrowserBackend({ baseUrl, manifest }, { cacheOnly: true, wasmGzipUrl: wasmUrl, wasmPaths });
  await backend.load();
  await backend.dispose();
  expect(ort.create).toHaveBeenCalledOnce();
  expect(release).toHaveBeenCalledOnce();
  expect(ort.env.wasm.wasmBinary).toBeUndefined();
  expect(fetch).not.toHaveBeenCalled();
  expect(writes).not.toHaveBeenCalled();
});

it("fails closed without a service worker controlling the cached factory import", async () => {
  const { manifest, fetch, writes } = await cacheFixture();
  vi.stubGlobal("navigator", { serviceWorker: { controller: null } });
  await expect(checkCachedBrowserPack({ baseUrl, manifest }, runtimeOptions))
    .rejects.toMatchObject({ code: "MODEL_NOT_READY" });
  expect(fetch).not.toHaveBeenCalled();
  expect(writes).not.toHaveBeenCalled();
});

it("rejects a cache-only worker load before posting it from an uncontrolled page", async () => {
  const { openBrowserWorker } = await import("../src/browser.js");
  const postMessage = vi.fn();
  class Worker {
    postMessage = postMessage;
    terminate() {}
  }
  vi.stubGlobal("Worker", Worker);
  vi.stubGlobal("navigator", { serviceWorker: { controller: null } });
  const worker = openBrowserWorker();
  try {
    await expect(worker.load({ model: { baseUrl }, cacheOnly: true, ...runtimeOptions }))
      .rejects.toMatchObject({ code: "MODEL_NOT_READY" });
    expect(postMessage).not.toHaveBeenCalled();
  } finally {
    await worker.dispose();
  }
});

it("validates Node options through both package entry points", async () => {
  await expect(createLocalATS({ runtime: "node", model: {}, intraOpNumThreads: 0 })).rejects.toThrow("intraOpNumThreads");
  expect(() => createNodeATS({ model: {}, interOpNumThreads: 1.5 })).toThrow("interOpNumThreads");
  expect(() => createNodeATS({ model: {}, executionMode: "other" as "parallel" })).toThrow("executionMode");
});

it("disposes tensors allocated before a later constructor fails", async () => {
  const dispose = vi.fn();
  let count = 0;
  class Tensor {
    data: number[] = [];
    constructor() { if (++count === 3) throw new Error("Tensor allocation failed"); }
    dispose = dispose;
  }
  const ort = { Tensor } as unknown as Ort;
  const session = { run: vi.fn() } as unknown as OrtSession;
  await expect(runReader(ort, session, { inputIds: [1, 2, 3], resumeStart: 1, membership: [[1, 0, 0]] }))
    .rejects.toThrow("Tensor allocation failed");
  expect(dispose).toHaveBeenCalledTimes(2);
  expect(session.run).not.toHaveBeenCalled();
});

it("rejects a worker acknowledgement for a different execution profile", async () => {
  const { openBrowserWorker } = await import("../src/runtime/onnx-worker.js");
  const pack = DEFAULT_PACK_CATALOG[0];
  if (pack.status !== "available") throw new Error("Missing fixture pack");
  const { manifest } = pack;
  const terminate = vi.fn();
  class Worker {
    terminate = terminate;
    onmessage?: (event: { data: object }) => void;
    postMessage({ id }: { id: number }) {
      queueMicrotask(() => this.onmessage?.({ data: { id, result: { persisted: true, identity: {
        modelId: manifest.id, modelVersion: manifest.version, modelSha256: manifest.sha256,
        tokenizerSha256: manifest.tokenizerSha256, executionProfileId: "other", runtime: "wasm",
      } } } }));
    }
  }
  vi.stubGlobal("Worker", Worker);
  const worker = openBrowserWorker();
  await expect(worker.load({ model: { manifest } })).rejects.toThrow("Invalid browser model session identity");
  expect(terminate).toHaveBeenCalledOnce();
});
