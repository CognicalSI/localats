import type { ModelInfo, ModelManifest } from "../types.js";
import type { ByteLevelBpeTokenizer } from "../tokenizer/bpe-tokenizer.js";

export interface ReaderInput {
  inputIds: number[];
  resumeStart: number;
  membership: number[][];
}
export interface ReaderOutput {
  bio: number[][];
  support: number[][];
  evidence: number[][];
}
export interface ReaderBackend {
  load(signal?: AbortSignal): Promise<void>;
  score(input: ReaderInput, signal?: AbortSignal): Promise<ReaderOutput>;
  dispose(): Promise<void>;
  getInfo(): ModelInfo;
  readonly tokenizer: ByteLevelBpeTokenizer;
  readonly maxTokens: number;
  readonly windowMaxTokens?: number;
  readonly windowOverlapTokens?: number;
  readonly persisted?: boolean;
  /** The BIO logits are independent of the requirement membership masks. */
  readonly independentBio?: boolean;
  readonly calibration: ModelManifest["calibration"];
}
