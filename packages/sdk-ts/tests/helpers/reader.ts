import { ByteLevelBpeTokenizer } from "../../src/index.js";
import type { ModelInfo, ModelManifest, ReaderBackend, ReaderInput } from "../../src/index.js";

export const calibration: ModelManifest["calibration"] = { temperature: 1, classBias: [0, 0, 0, 0] };
export class MockReader implements ReaderBackend {
  readonly calibration = calibration;
  readonly maxTokens: number = 256;
  readonly calls: ReaderInput[] = [];
  constructor(readonly tokenizer: ByteLevelBpeTokenizer) {}
  async load() {}
  async dispose() {}
  async score(request: ReaderInput) {
    this.calls.push(request);
    return {
      bio: request.inputIds.map(() => [1, 0, 0, 0, 0]),
      support: request.membership.map(() => [8, 0, 0, 0]),
      evidence: request.membership.map(() => request.inputIds.map(() => 0)),
    };
  }
  getInfo(): ModelInfo {
    return { id: "localats-v1-fixture", version: "1.0.0", backend: "mock", runtime: "test", sha256: "0".repeat(64) };
  }
}
