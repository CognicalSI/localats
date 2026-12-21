import type { ReaderBackend, ReaderInput, ReaderOutput } from "./backend.js";
import type { ModelInfo, ModelManifest, SessionIdentity } from "../types.js";
import { ByteLevelBpeTokenizer } from "../tokenizer/bpe-tokenizer.js";
import { loadPack } from "./pack-store.js";
import type { LoadedPack, PackSource, Progress } from "./pack-store.js";

type OrtTensor = { data: ArrayLike<number | bigint>; dispose?(): void };
export interface OrtSession {
  run(feeds: Record<string, OrtTensor>, names?: string[]): Promise<Record<string, OrtTensor>>;
  release(): Promise<void>;
}
export interface OrtSessionOptions {
  executionProviders: string[];
  intraOpNumThreads?: number;
  interOpNumThreads?: number;
  executionMode?: "sequential" | "parallel";
}
export interface Ort {
  Tensor: new (type: "int64" | "float32", data: BigInt64Array | Float32Array, dims: number[]) => OrtTensor;
  InferenceSession: { create(bytes: Uint8Array, options: OrtSessionOptions): Promise<OrtSession> };
}
export interface SessionOptions {
  runtime: string;
  fallbackReason?: string;
  ort: Ort;
  session: OrtSession;
}
const outputs = ["req_bio_logits", "support_logits", "evidence_logits"];

export function validateContextLimits(maxTokens: number, windowMaxTokens?: number, windowOverlapTokens?: number) {
  for (const [name, value, minimum] of [
    ["maxTokens", maxTokens, 8], ["windowMaxTokens", windowMaxTokens, 8], ["windowOverlapTokens", windowOverlapTokens, 0],
  ] as const) {
    if (value !== undefined && (!Number.isInteger(value) || value < minimum || value > 7999)) {
      throw new RangeError(`${name} must be an integer between ${minimum} and 7999`);
    }
  }
}

function matrix(out: OrtTensor | undefined, height: number, width: number) {
  if (out?.data.length !== height * width) throw new Error("Unexpected ONNX output dimensions");
  const values = Array.from(out.data, Number);
  if (!values.every(Number.isFinite)) throw new Error("ONNX returned non-finite logits");
  return Array.from({ length: height }, (_, i) => values.slice(i * width, (i + 1) * width));
}

export async function runReader(ort: Ort, session: OrtSession, request: ReaderInput, fetchPredictionHeads = true): Promise<ReaderOutput> {
  const { inputIds, resumeStart, membership } = request;
  const n = inputIds.length;
  const r = membership.length;
  const feeds: Record<string, OrtTensor> = {};
  let result: Record<string, OrtTensor> = {};
  try {
    feeds.input_ids = new ort.Tensor("int64", BigInt64Array.from(inputIds, BigInt), [1, n]);
    feeds.attention_mask = new ort.Tensor("int64", new BigInt64Array(n).fill(1n), [1, n]);
    feeds.resume_mask = new ort.Tensor("float32", Float32Array.from(inputIds, (_, i) => Number(i >= resumeStart && i < n - 1)), [1, n]);
    feeds.req_membership = new ort.Tensor("float32", Float32Array.from(membership.flat()), [r, n]);
    result = await session.run(feeds, fetchPredictionHeads ? outputs : undefined);
    return {
      bio: matrix(result.req_bio_logits, n, 5),
      support: matrix(result.support_logits, r, 4),
      evidence: matrix(result.evidence_logits, r, n),
    };
  } finally {
    for (const tensor of new Set([...Object.values(feeds), ...Object.values(result)])) tensor.dispose?.();
  }
}

export class OnnxReader implements ReaderBackend {
  readonly independentBio = true;
  private active?: SessionOptions;
  private manifest?: ModelManifest;
  private parsedTokenizer?: ByteLevelBpeTokenizer;
  private tokenizerSha256?: string;
  private loading?: Promise<void>;
  private isPersisted = false;

  constructor(private model: PackSource, private readonly open: (
    bytes: Uint8Array, tokenizer: ByteLevelBpeTokenizer, signal?: AbortSignal,
  ) => Promise<SessionOptions>, private progress?: Progress, private readonly tokenLimit = 7999,
  private readonly windowMaxTokensOption?: number, private readonly windowOverlapTokensOption?: number,
  private readonly cacheOnly = false, private prepared?: LoadedPack) {
    validateContextLimits(tokenLimit, windowMaxTokensOption, windowOverlapTokensOption);
  }

  get tokenizer() {
    if (!this.parsedTokenizer) throw new Error("Load the LocalATS reader first");
    return this.parsedTokenizer;
  }
  get maxTokens() {
    if (!this.manifest) throw new Error("Load the LocalATS reader first");
    return Math.min(this.manifest.maxTokens, this.tokenLimit, this.active?.runtime === "wasm" ? 4096 : 7999);
  }
  get windowMaxTokens() {
    return this.windowMaxTokensOption ?? this.manifest?.windowMaxTokens;
  }
  get windowOverlapTokens() {
    return this.windowOverlapTokensOption ?? this.manifest?.windowOverlapTokens;
  }
  get persisted() { return this.isPersisted; }
  get calibration() {
    if (!this.manifest) throw new Error("Load the LocalATS reader first");
    return this.manifest.calibration;
  }

  load(signal?: AbortSignal): Promise<void> {
    if (this.active) return Promise.resolve();
    this.loading ??= this.initialize(signal).finally(() => { this.loading = undefined; });
    return this.loading;
  }

  private async initialize(signal?: AbortSignal) {
    const { manifest, bytes, tokenizerJson, tokenizerSha256, persisted } = this.prepared ??
      await loadPack(this.model, this.progress, signal, this.cacheOnly);
    this.prepared = undefined;
    this.progress = undefined;
    this.model = { baseUrl: this.model.baseUrl, manifest };
    const tokenizer = new ByteLevelBpeTokenizer(tokenizerJson);
    const active = await this.open(bytes, tokenizer, signal);
    if (signal?.aborted) {
      await active.session.release();
      signal.throwIfAborted();
    }
    this.active = active;
    this.manifest = manifest;
    this.parsedTokenizer = tokenizer;
    this.tokenizerSha256 = tokenizerSha256;
    this.isPersisted = persisted;
  }

  async score(input: ReaderInput, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const active = this.active;
    if (!active) throw new Error("Load the LocalATS reader first");
    // The native ORT JS binding can associate subset fetches with the
    // graph's output order. Fetch every output on Node and read by name.
    const result = await runReader(active.ort, active.session, input, active.runtime !== "node-cpu");
    signal?.throwIfAborted();
    return result;
  }

  getInfo(): ModelInfo {
    const m = this.manifest;
    const active = this.active;
    if (!m || !active) throw new Error("Load the LocalATS reader first");
    return { id: m.id, version: m.version, backend: "onnx", runtime: active.runtime, sha256: m.sha256,
      ...(active.fallbackReason ? { fallbackReason: active.fallbackReason } : {}) };
  }

  getSessionIdentity(executionProfileId: string): SessionIdentity {
    const { id, version, sha256, runtime } = this.getInfo();
    return { modelId: id, modelVersion: version, modelSha256: sha256,
      tokenizerSha256: this.tokenizerSha256!, executionProfileId, runtime };
  }

  async dispose() {
    await this.loading?.catch(() => undefined);
    const active = this.active;
    this.active = undefined;
    this.manifest = undefined;
    this.parsedTokenizer = undefined;
    this.tokenizerSha256 = undefined;
    this.prepared = undefined;
    this.progress = undefined;
    this.model = { baseUrl: this.model.baseUrl, manifest: this.model.manifest };
    this.isPersisted = false;
    await active?.session.release();
  }
}
