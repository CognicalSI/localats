import { createWithBackend } from "./runtime/client.js";
import type { CommonOptions } from "./runtime/client.js";
import type { LocalATS } from "./types.js";
import type { ReaderBackend } from "./runtime/backend.js";
import type { PackSource, Progress } from "./runtime/pack-store.js";
import type { NodeExecutionOptions } from "./runtime/onnx-node.js";
import type { BrowserOptions } from "./runtime/onnx-browser.js";

export type * from "./types.js";
export * from "./catalog/index.js";
export type { NodeExecutionOptions } from "./runtime/onnx-node.js";
export type * from "./runtime/backend.js";
export type { PackSource, Progress } from "./runtime/pack-store.js";
export { PackLoadError } from "./runtime/pack-store.js";
export { ByteLevelBpeTokenizer } from "./tokenizer/bpe-tokenizer.js";
export { extractDocument } from "./ingest/index.js";
export type { ExtractedDocument } from "./ingest/index.js";
export { normalizeText, normalizeWithOffsets } from "./ingest/normalize.js";

export interface BrowserLocalOptions extends CommonOptions, BrowserOptions {
  model: PackSource;
  worker?: boolean;
  onProgress?: Progress;
}
export type NodeLocalOptions = CommonOptions & NodeExecutionOptions & {
  runtime: "node"; model: PackSource; onProgress?: Progress;
  maxTokens?: number; windowMaxTokens?: number; windowOverlapTokens?: number;
};
export type LocalOptions = BrowserLocalOptions | NodeLocalOptions | (CommonOptions & { backend: ReaderBackend });

export async function createLocalATS(options: LocalOptions): Promise<LocalATS> {
  if ("backend" in options) return createWithBackend(options.backend, options);
  if (options.runtime === "node") {
    const { createNodeBackend } = await import("./runtime/onnx-node.js");
    const { maxTokens, windowMaxTokens, windowOverlapTokens, intraOpNumThreads, interOpNumThreads, executionMode } = options;
    return createWithBackend(createNodeBackend(options.model, options.onProgress, {
      maxTokens, windowMaxTokens, windowOverlapTokens, intraOpNumThreads, interOpNumThreads, executionMode,
    }), options);
  }
  const { signal, onProgress, worker, ...rest } = options;
  if (worker ?? (typeof Worker !== "undefined" && typeof document !== "undefined")) {
    const { createWorkerATS } = await import("./runtime/onnx-worker.js");
    return createWorkerATS(rest, signal, onProgress);
  }
  const { createBrowserBackend } = await import("./runtime/onnx-browser.js");
  return createWithBackend(createBrowserBackend(rest.model, rest, onProgress), options);
}
