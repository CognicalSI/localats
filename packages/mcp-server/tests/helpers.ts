import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { DEFAULT_PACK_CATALOG } from "@cognical/localats/catalog";
import type { AvailablePack } from "@cognical/localats/catalog";
import type { PackStoreConfig } from "../dist/config.js";

export async function tempDirectory() {
  const parent = resolve(".cache");
  await mkdir(parent, { recursive: true, mode: 0o700 });
  const path = await mkdtemp(join(parent, "t1-test-"));
  return { path, close: () => rm(path, { recursive: true, force: true }) };
}

export function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((success, fail) => { resolve = success; reject = fail; });
  return { promise, resolve, reject };
}

const tokenizer = Buffer.from(JSON.stringify({ model: { type: "BPE", vocab: { "[CLS]": 1, "[SEP]": 2, "[UNK]": 3 } } }));
const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

export function packFixture(suffix = "fixture", version = "1.1.0", bytes: Buffer = Buffer.from("fixture weights")) {
  const template = DEFAULT_PACK_CATALOG.find((p): p is AvailablePack => p.status === "available")!;
  const id = `localats-v1-${suffix}`;
  const pack: AvailablePack = {
    ...structuredClone(template), id, version, tokenizerBytes: tokenizer.byteLength,
    manifest: { ...template.manifest, id, version, bytes: bytes.byteLength, filename: id + ".onnx",
      sha256: digest(bytes), tokenizerSha256: digest(tokenizer) },
  };
  return { pack, bytes, tokenizer };
}

export function packConfig(root: string, custom = false): PackStoreConfig {
  return { modelDirectory: root, cacheLocationKind: custom ? "custom" : "default",
    offline: custom, modelBaseUrl: "https://models.example.test/packs/" };
}

export function localDownload(fixture: ReturnType<typeof packFixture>): typeof fetch {
  return async (input) => new Response(String(input).endsWith("/tokenizer.json")
    ? new Uint8Array(fixture.tokenizer) : new Uint8Array(fixture.bytes));
}

export async function writeFlatPack(root: string, fixture: ReturnType<typeof packFixture>) {
  await mkdir(root, { recursive: true });
  await writeFile(join(root, "model_manifest.json"), JSON.stringify(fixture.pack.manifest));
  await writeFile(join(root, "tokenizer.json"), fixture.tokenizer);
  await writeFile(join(root, fixture.pack.manifest.filename), fixture.bytes);
}
