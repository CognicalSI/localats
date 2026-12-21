import type { ModelManifest, Policy } from "../types.js";

export interface ExecutionProfile {
  readonly id: string;
  readonly maxTokens: number;
  readonly windowMaxTokens: number;
  readonly windowOverlapTokens: number;
  readonly policy: Policy;
}
export interface LanguagePair { readonly job: string; readonly resume: string }
export interface PipelineBinding { readonly pipelineId: string; readonly rulesetVersion: string }
export type PackRuntime = "browser-wasm" | "node-cpu" | "python-onnx" | "python-torch";
export interface PackCapabilities {
  readonly runtimes: readonly PackRuntime[];
  readonly languagePairs: readonly LanguagePair[];
  readonly pipeline: PipelineBinding;
}
interface PackDescriptor {
  readonly id: string;
  readonly languages: readonly string[];
  readonly segments: readonly string[];
  readonly tier: "browser-32m" | "pro-150m" | "server-1b";
  readonly priority: number;
}
export interface PlannedPack extends PackDescriptor { readonly status: "planned" }
export interface AvailablePack extends PackDescriptor {
  readonly status: "available";
  readonly version: string;
  readonly manifest: ModelManifest & { tokenizerSha256: string };
  readonly tokenizerBytes: number;
  readonly executionProfile: ExecutionProfile;
  readonly capabilities: PackCapabilities;
  readonly downloadBaseUrl?: string;
}
export type CatalogEntry = AvailablePack | PlannedPack;
export type PackCatalog = readonly CatalogEntry[];

export const LOCALATS_V1_EXECUTION_PROFILE = Object.freeze({
  id: "localats-v1-4096-strict", maxTokens: 4096, windowMaxTokens: 4096,
  windowOverlapTokens: 256, policy: "strict",
} as const);
export const SUPPORTED_PIPELINES = Object.freeze(["tech-en-v1"] as const);
const EUROPEAN = ["de", "es", "fr", "it", "nl", "pt"];

export function executionProfileId(max: number, window: number, overlap: number, policy: Policy): string {
  const qualified = LOCALATS_V1_EXECUTION_PROFILE;
  return max === qualified.maxTokens && window === qualified.windowMaxTokens
    && overlap === qualified.windowOverlapTokens && policy === qualified.policy
    ? qualified.id : `localats-v1-${max}-${window}-${overlap}-${policy}`;
}

function freezeCatalog<T>(value: T): T {
  if (value && typeof value === "object") {
    Object.values(value).forEach(freezeCatalog);
    Object.freeze(value);
  }
  return value;
}

export const DEFAULT_PACK_CATALOG: PackCatalog = freezeCatalog([
  {
    status: "available", id: "localats-v1-32m-tech-en", version: "1.1.0", languages: ["en"],
    segments: ["tech"], tier: "browser-32m", priority: 100,
    manifest: {
      schemaVersion: "localats.model.v1", id: "localats-v1-32m-tech-en", version: "1.1.0",
      filename: "localats-v1-32m-tech-en.onnx", bytes: 46292122,
      sha256: "04752fe28e4cd5cc664b09fab98c4834db72491efd7054f29cd636ec1ef7a26c",
      tokenizerSha256: "6c8aaa9a542084f2457eab775d4eeb51f92a70c0fd9de28d5edb0ddec3c08d30",
      maxTokens: 7999, windowMaxTokens: 4096, windowOverlapTokens: 256,
      calibration: { temperature: 1.2531802920794555, classBias: [0, 0, 0, 0] },
    },
    tokenizerBytes: 3583228, executionProfile: LOCALATS_V1_EXECUTION_PROFILE,
    capabilities: {
      runtimes: ["browser-wasm", "node-cpu", "python-onnx"],
      languagePairs: [{ job: "en", resume: "en" }],
      pipeline: { pipelineId: "tech-en-v1", rulesetVersion: "1.1.3" },
    },
    downloadBaseUrl: "https://models.localats.com",
  },
  ...["tech", "legal", "marketing"].flatMap((segment): PlannedPack[] =>
    (segment === "tech" ? ["eu"] : ["en", "eu"]).map((region) => ({
      status: "planned", id: `${segment}-${region}`, languages: region === "en" ? ["en"] : EUROPEAN,
      segments: [segment], tier: "browser-32m", priority: 0,
    }))),
] satisfies CatalogEntry[]);
