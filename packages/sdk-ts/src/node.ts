import { createWithBackend } from "./runtime/client.js";
import { createNodeBackend } from "./runtime/onnx-node.js";
import type { NodeBackendOptions } from "./runtime/onnx-node.js";
import type { CommonOptions } from "./runtime/client.js";
import type { PackSource, Progress } from "./runtime/pack-store.js";

export type * from "./types.js";
export type { NodeExecutionOptions, NodeBackendOptions } from "./runtime/onnx-node.js";
export { createNodeBackend };

export function createLocalATS({ model, onProgress, policy, signal, pdfWorkerUrl, ...options }:
  CommonOptions & NodeBackendOptions & { model: PackSource; onProgress?: Progress }) {
  return createWithBackend(createNodeBackend(model, onProgress, options), { policy, signal, pdfWorkerUrl });
}
