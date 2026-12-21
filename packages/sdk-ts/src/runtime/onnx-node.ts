import { LOCALATS_V1_EXECUTION_PROFILE } from "../catalog/default-catalog.js";
import { OnnxReader } from "./onnx-reader.js";
import type { Ort, OrtSessionOptions } from "./onnx-reader.js";
import type { PackSource, Progress } from "./pack-store.js";

export interface NodeExecutionOptions {
  intraOpNumThreads?: number;
  interOpNumThreads?: number;
  executionMode?: "sequential" | "parallel";
}
export interface NodeBackendOptions extends NodeExecutionOptions {
  maxTokens?: number;
  windowMaxTokens?: number;
  windowOverlapTokens?: number;
}

export function createNodeBackend(model: PackSource, progress?: Progress, {
  maxTokens = LOCALATS_V1_EXECUTION_PROFILE.maxTokens,
  windowMaxTokens = LOCALATS_V1_EXECUTION_PROFILE.windowMaxTokens,
  windowOverlapTokens = LOCALATS_V1_EXECUTION_PROFILE.windowOverlapTokens,
  intraOpNumThreads, interOpNumThreads, executionMode,
}: NodeBackendOptions = {}) {
  for (const [name, value] of Object.entries({ intraOpNumThreads, interOpNumThreads })) {
    if (value !== undefined && (!Number.isInteger(value) || value < 1 || value > 2_147_483_647)) {
      throw new RangeError(`${name} must be a positive 32-bit integer`);
    }
  }
  if (executionMode !== undefined && executionMode !== "sequential" && executionMode !== "parallel") {
    throw new RangeError("executionMode must be sequential or parallel");
  }
  const sessionOptions: OrtSessionOptions = {
    executionProviders: ["cpu"],
    ...(intraOpNumThreads !== undefined && { intraOpNumThreads }),
    ...(interOpNumThreads !== undefined && { interOpNumThreads }),
    ...(executionMode !== undefined && { executionMode }),
  };
  return new OnnxReader(model, async (bytes) => {
    const name = "onnxruntime-node";
    const ort = await import(name) as Ort;
    const session = await ort.InferenceSession.create(bytes, sessionOptions);
    return { ort, session, runtime: "node-cpu" };
  }, progress, maxTokens, windowMaxTokens, windowOverlapTokens);
}
