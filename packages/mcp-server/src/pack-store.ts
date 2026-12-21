import { createHash } from "node:crypto";
import { lstat, mkdir, mkdtemp, open, realpath, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { DEFAULT_PACK_CATALOG, LOCALATS_V1_EXECUTION_PROFILE, validatePackCatalog } from "@cognical/localats/catalog";
import type { AvailablePack, PackCatalog } from "@cognical/localats/catalog";
import type { ModelManifest, SessionIdentity } from "@cognical/localats";
import { httpsBaseUrl } from "./config.js";
import type { PackStoreConfig } from "./config.js";
import { ToolError, safeError } from "./errors.js";
import { acquireInstallLock } from "./install-lock.js";
import { canonicalDirectory, hasFsCode, localPath, openRegularFile, readBounded } from "./local-path.js";

const METADATA_LIMIT = 64 * 1024;
const ASSET_CHUNK_BYTES = 64 * 1024;
const MANIFEST_NAME = "model_manifest.json";
const TOKENIZER_NAME = "tokenizer.json";
const READY_NAME = "ready.json";
const integrityError = () => new ToolError("MODEL_INTEGRITY_FAILED");

export interface VerifiedPack {
  identity: SessionIdentity;
  manifest: ModelManifest;
  bytes: Uint8Array;
  tokenizerBytes: Uint8Array;
}

type Asset = { name: string; bytes: number; sha256: string };

function identityFor(pack: AvailablePack): SessionIdentity {
  return {
    modelId: pack.id, modelVersion: pack.version, modelSha256: pack.manifest.sha256,
    tokenizerSha256: pack.manifest.tokenizerSha256, executionProfileId: pack.executionProfile.id, runtime: "node-cpu",
  };
}

function assets(pack: AvailablePack): [Asset, Asset] {
  return [
    { name: pack.manifest.filename, bytes: pack.manifest.bytes, sha256: pack.manifest.sha256 },
    { name: TOKENIZER_NAME, bytes: pack.tokenizerBytes, sha256: pack.manifest.tokenizerSha256 },
  ];
}

async function openPackFile(path: string) {
  const file = await openRegularFile(path);
  try {
    if (await realpath(path) !== path) throw integrityError();
    return file;
  } catch (error) {
    await file.handle.close();
    throw error;
  }
}

async function expectRecord(path: string, expected: unknown) {
  const { handle, stat } = await openPackFile(path);
  try {
    if (stat.size > METADATA_LIMIT) throw integrityError();
    const text = await readBounded(handle, METADATA_LIMIT, "MODEL_INTEGRITY_FAILED");
    if (!isDeepStrictEqual(JSON.parse(text.toString("utf8")), expected)) throw integrityError();
  } finally {
    await handle.close();
  }
}

function verifyAsset(directory: string, asset: Asset, retain: true): Promise<Buffer>;
function verifyAsset(directory: string, asset: Asset, retain: false, signal?: AbortSignal): Promise<undefined>;
async function verifyAsset(directory: string, asset: Asset, retain: boolean, signal?: AbortSignal): Promise<Buffer | undefined> {
  try {
    const { handle, stat } = await openPackFile(join(directory, asset.name));
    try {
      if (stat.size !== asset.bytes) throw integrityError();
      const data = retain ? Buffer.allocUnsafe(asset.bytes) : undefined;
      const chunk = Buffer.allocUnsafe(ASSET_CHUNK_BYTES);
      const digest = createHash("sha256");
      let total = 0;
      for (;;) {
        if (signal?.aborted) throw new ToolError("CANCELLED");
        const { bytesRead } = await handle.read(chunk, 0, Math.min(chunk.length, asset.bytes + 1 - total), null);
        if (bytesRead === 0) break;
        if (total + bytesRead > asset.bytes) throw integrityError();
        digest.update(chunk.subarray(0, bytesRead));
        if (data) chunk.copy(data, total, 0, bytesRead);
        total += bytesRead;
      }
      if (total !== asset.bytes || digest.digest("hex") !== asset.sha256) throw integrityError();
      return data;
    } finally {
      await handle.close();
    }
  } catch {
    if (signal?.aborted) throw new ToolError("CANCELLED");
    throw integrityError();
  }
}

async function verifyDirectory(path: string) {
  const stat = await lstat(path);
  if (!stat.isDirectory() || await realpath(path) !== path) throw integrityError();
}

async function writePrivate(path: string, data: string) {
  const file = await open(path, "wx", 0o600);
  try {
    await file.writeFile(data);
    await file.sync();
  } finally {
    await file.close();
  }
}

async function syncDir(path: string) {
  if (process.platform === "win32") return;
  const handle = await open(path, "r");
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function download(fetcher: typeof fetch, url: URL, path: string, asset: Asset, signal?: AbortSignal) {
  const result = await fetcher(url, { redirect: "error", credentials: "omit", signal, headers: { "Accept-Encoding": "identity" } });
  if (!result.ok || result.redirected || !result.body) {
    await result.body?.cancel().catch(() => undefined);
    throw integrityError();
  }
  const reader = result.body.getReader();
  const digest = createHash("sha256");
  let length = 0;
  try {
    const file = await open(path, "wx", 0o600);
    try {
      for (;;) {
        if (signal?.aborted) throw new ToolError("CANCELLED");
        const { done, value } = await reader.read();
        if (done) break;
        length += value.length;
        if (length > asset.bytes) throw integrityError();
        digest.update(value);
        await file.writeFile(value);
      }
      if (length !== asset.bytes || digest.digest("hex") !== asset.sha256) throw integrityError();
      await file.sync();
    } finally {
      await file.close();
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

export class ModelPackStore {
  private readonly config: PackStoreConfig;
  private readonly catalog: PackCatalog;
  private readonly fetcher: typeof fetch;

  constructor(config: PackStoreConfig, {
    catalog = DEFAULT_PACK_CATALOG, fetcher = globalThis.fetch,
  }: { catalog?: PackCatalog; fetcher?: typeof fetch } = {}) {
    validatePackCatalog(catalog);
    this.catalog = structuredClone(catalog);
    this.config = {
      ...config, modelDirectory: localPath(config.modelDirectory, process.cwd()),
      modelBaseUrl: httpsBaseUrl(config.modelBaseUrl),
    };
    this.fetcher = fetcher;
  }

  get cacheLocationKind() { return this.config.cacheLocationKind; }

  private pack(packId: string): AvailablePack {
    const pack = this.catalog.find((item): item is AvailablePack =>
      item.id === packId && item.status === "available" && item.capabilities.runtimes.includes("node-cpu"));
    if (!pack) throw new ToolError("UNSUPPORTED_MODEL");
    if (pack.manifest.filename !== `${pack.id}.onnx`
      || !isDeepStrictEqual(pack.executionProfile, LOCALATS_V1_EXECUTION_PROFILE)
      || pack.capabilities.pipeline.pipelineId !== "tech-en-v1"
      || pack.capabilities.pipeline.rulesetVersion !== "1.1.3") throw new ToolError("UNSUPPORTED_PIPELINE");
    return pack;
  }

  expectedIdentity(packId: string): SessionIdentity { return identityFor(this.pack(packId)); }

  private async canonicalRoot(): Promise<string> {
    try {
      return await canonicalDirectory(this.config.modelDirectory);
    } catch (error) {
      if (hasFsCode(error, "ENOENT")) throw new ToolError("MODEL_NOT_INSTALLED");
      throw integrityError();
    }
  }

  private directory(pack: AvailablePack, root: string): string {
    return this.cacheLocationKind === "custom" ? root : join(root, pack.id, pack.version);
  }

  private async verifyPackDirectory(pack: AvailablePack, root: string): Promise<string> {
    const directory = this.directory(pack, root);
    try {
      // Even when the configured path has symlinked ancestors, nothing
      // inside the canonical cache root may be a symlink.
      if (this.cacheLocationKind === "default") {
        await verifyDirectory(dirname(directory));
        await verifyDirectory(directory);
      }
    } catch (error) {
      if (hasFsCode(error, "ENOENT")) throw new ToolError("MODEL_NOT_INSTALLED");
      throw integrityError();
    }

    try {
      if (this.cacheLocationKind === "default") await expectRecord(join(directory, READY_NAME), identityFor(pack));
      await expectRecord(join(directory, MANIFEST_NAME), pack.manifest);
      return directory;
    } catch {
      throw integrityError();
    }
  }

  private async checkInstalledPack(pack: AvailablePack, root: string, signal?: AbortSignal): Promise<void> {
    const directory = await this.verifyPackDirectory(pack, root);
    const [weights, tokenizer] = assets(pack);
    await verifyAsset(directory, tokenizer, false, signal);
    await verifyAsset(directory, weights, false, signal);
  }

  async loadVerifiedPack(packId: string): Promise<VerifiedPack> {
    const pack = this.pack(packId);
    const directory = await this.verifyPackDirectory(pack, await this.canonicalRoot());
    const [weights, tokenizer] = assets(pack);
    const tokenizerBytes = await verifyAsset(directory, tokenizer, true);
    const bytes = await verifyAsset(directory, weights, true);
    return { identity: identityFor(pack), manifest: structuredClone(pack.manifest), bytes, tokenizerBytes };
  }

  async inspect(signal?: AbortSignal) {
    const entries = this.catalog.filter((pack): pack is AvailablePack =>
      pack.status === "available" && pack.capabilities.runtimes.includes("node-cpu"));
    const installedModels = [];
    for (const pack of entries) {
      if (signal?.aborted) throw new ToolError("CANCELLED");
      const { modelId, modelVersion, modelSha256, tokenizerSha256 } = identityFor(pack);
      let integrity: "verified" | "missing" | "failed";
      try {
        await this.checkInstalledPack(this.pack(pack.id), await this.canonicalRoot(), signal);
        integrity = "verified";
      } catch (error) {
        if (signal?.aborted) throw new ToolError("CANCELLED");
        integrity = error instanceof ToolError && error.code === "MODEL_NOT_INSTALLED" ? "missing" : "failed";
      }
      installedModels.push({ modelId, modelVersion, modelSha256, tokenizerSha256, integrity });
    }
    return { schemaVersion: "localats.tool.model-status.v1" as const, activeSession: null, installedModels,
      availableModels: structuredClone(entries), plannedModels: structuredClone(this.catalog.filter((pack) => pack.status === "planned")),
      supportedLanguages: [...new Set(entries.flatMap(({ languages }) => languages))].sort(),
      supportedSegments: [...new Set(entries.flatMap(({ segments }) => segments))].sort(),
      offlineReady: installedModels.some(({ integrity }) => integrity === "verified"),
      cacheLocationKind: this.cacheLocationKind,
    };
  }

  async installPack(packId: string, signal?: AbortSignal): Promise<SessionIdentity> {
    if (this.config.offline || this.cacheLocationKind === "custom") throw new ToolError("ACCESS_DENIED");
    const pack = this.pack(packId);
    let release: (() => Promise<void>) | undefined;
    let staging: string | undefined;
    try {
      if (signal?.aborted) throw new ToolError("CANCELLED");
      await mkdir(this.config.modelDirectory, { recursive: true, mode: 0o700 });
      const root = await this.canonicalRoot();
      const directory = this.directory(pack, root);
      const parent = dirname(directory);
      await mkdir(parent, { recursive: true, mode: 0o700 });
      await verifyDirectory(parent);
      release = await acquireInstallLock(join(parent, ".install.lock"));
      try {
        await this.checkInstalledPack(pack, root, signal);
        return identityFor(pack);
      } catch (error) {
        // An incomplete version occupies its immutable name. Keeping it in
        // place avoids moving data that may need operator inspection.
        if (!(error instanceof ToolError) || error.code !== "MODEL_NOT_INSTALLED") throw error;
      }
      staging = await mkdtemp(join(parent, ".stage-"));
      for (const asset of assets(pack)) {
        const url = new URL(`${pack.id}/${asset.name}`, this.config.modelBaseUrl);
        await download(this.fetcher, url, join(staging, asset.name), asset, signal);
      }
      const identity = identityFor(pack);
      await writePrivate(join(staging, MANIFEST_NAME), JSON.stringify(pack.manifest));
      await writePrivate(join(staging, READY_NAME), JSON.stringify(identity));
      await syncDir(staging);
      if (signal?.aborted) throw new ToolError("CANCELLED");
      await rename(staging, directory);
      staging = undefined;
      await syncDir(parent);
      return identity;
    } catch (error) {
      if (signal?.aborted) throw new ToolError("CANCELLED");
      throw safeError(error, "MODEL_INTEGRITY_FAILED");
    } finally {
      try {
        if (staging) await rm(staging, { recursive: true, force: true }).catch(() => undefined);
      } finally {
        await release?.().catch(() => undefined);
      }
    }
  }
}
