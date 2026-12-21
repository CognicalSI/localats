import { access, chmod, lstat, mkdir, readdir, readFile, rename, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { once } from "node:events";
import { fork } from "node:child_process";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ModelPackStore } from "../dist/pack-store.js";
import { localDownload, packConfig, packFixture, tempDirectory, writeFlatPack, deferred } from "./helpers.js";

let scratch: Awaited<ReturnType<typeof tempDirectory>>;
beforeEach(async () => { scratch = await tempDirectory(); });
afterEach(async () => { await scratch.close(); });

it("publishes a private pinned version only after both streaming downloads and a ready marker", async () => {
  const fixture = packFixture();
  const config = packConfig(scratch.path);
  const fetched = deferred();
  const finish = deferred();
  const fetcher = vi.fn<typeof fetch>(async (url, options) => {
    expect(options).toMatchObject({ credentials: "omit", redirect: "error" });
    if (String(url).endsWith("tokenizer.json")) {
      fetched.resolve();
      await finish.promise;
    }
    return localDownload(fixture)(url);
  });
  const store = new ModelPackStore(config, { catalog: [fixture.pack], fetcher });
  const install = store.installPack(fixture.pack.id);
  try {
    await Promise.race([fetched.promise, install.then(() => { throw new Error("Published before the tokenizer completed"); })]);
    await expect(store.loadVerifiedPack(fixture.pack.id)).rejects.toMatchObject({ code: "MODEL_NOT_INSTALLED" });
    const processFolder = join(scratch.path, fixture.pack.id);
    const stageName = (await readdir(processFolder)).find((name) => name.startsWith(".stage-"))!;
    if (process.platform !== "win32") expect((await lstat(join(processFolder, stageName))).mode & 0o777).toBe(0o700);
  } finally { finish.resolve(); }
  const identity = await install;
  expect(await store.loadVerifiedPack(fixture.pack.id)).toMatchObject({ identity, bytes: fixture.bytes });
  const directory = join(scratch.path, fixture.pack.id, fixture.pack.version);
  expect(await readdir(directory)).toEqual(["localats-v1-fixture.onnx", "model_manifest.json", "ready.json", "tokenizer.json"]);
  if (process.platform !== "win32") {
    for (const name of await readdir(directory)) expect((await lstat(join(directory, name))).mode & 0o777).toBe(0o600);
  }
  expect(JSON.parse(await readFile(join(directory, "ready.json"), "utf8"))).toEqual(identity);
  await store.installPack(fixture.pack.id);
  expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([
    "https://models.example.test/packs/localats-v1-fixture/localats-v1-fixture.onnx",
    "https://models.example.test/packs/localats-v1-fixture/tokenizer.json",
  ]);
});

it("provisions and verifies under symlinked ancestors and rejects model-root and cache-entry symlinks", async () => {
  const fixture = packFixture();
  const parent = join(scratch.path, "parent");
  const alias = join(scratch.path, "alias");
  await mkdir(parent);
  await symlink(parent, alias, "dir");
  const modelRoot = join(alias, "models");
  const physicalRoot = join(parent, "models");
  const fetcher = vi.fn(localDownload(fixture));
  const options = { catalog: [fixture.pack], fetcher };
  const store = new ModelPackStore(packConfig(modelRoot), options);
  const identity = await store.installPack(fixture.pack.id);
  const version = join(physicalRoot, fixture.pack.id, fixture.pack.version);
  expect(await readdir(version)).toContain("ready.json");
  const reader = new ModelPackStore({ ...packConfig(modelRoot), offline: true }, options);
  await expect(reader.loadVerifiedPack(fixture.pack.id)).resolves.toMatchObject({ identity, bytes: fixture.bytes });
  expect((await reader.inspect()).installedModels[0].integrity).toBe("verified");

  const flatRoot = join(alias, "flat");
  await writeFlatPack(flatRoot, fixture);
  const flat = new ModelPackStore(packConfig(flatRoot, true), options);
  await expect(flat.loadVerifiedPack(fixture.pack.id)).resolves.toMatchObject({ identity });

  const leaf = join(scratch.path, "linked-root");
  await symlink(physicalRoot, leaf, "dir");
  const linked = new ModelPackStore(packConfig(leaf), options);
  await expect(linked.installPack(fixture.pack.id)).rejects.toMatchObject({ code: "MODEL_INTEGRITY_FAILED" });
  await expect(linked.loadVerifiedPack(fixture.pack.id)).rejects.toMatchObject({ code: "MODEL_INTEGRITY_FAILED" });
  expect(fetcher).toHaveBeenCalledTimes(2);

  const moved = join(parent, "moved-version");
  await rename(version, moved);
  await symlink(moved, version, "dir");
  await expect(reader.loadVerifiedPack(fixture.pack.id)).rejects.toMatchObject({ code: "MODEL_INTEGRITY_FAILED" });
  expect((await reader.inspect()).installedModels[0].integrity).toBe("failed");
});

it("serializes competing installers through an exclusive per-pack lock", async () => {
  const fixture = packFixture();
  const entered = deferred();
  const proceed = deferred();
  const slow = new ModelPackStore(packConfig(scratch.path), {
    catalog: [fixture.pack], fetcher: async (url) => { entered.resolve(); await proceed.promise; return localDownload(fixture)(url); },
  });
  const fastFetch = vi.fn(localDownload(fixture));
  const contender = new ModelPackStore(packConfig(scratch.path), { catalog: [fixture.pack], fetcher: fastFetch });
  const install = slow.installPack(fixture.pack.id);
  try {
    await Promise.race([entered.promise, install.then(() => { throw new Error("Published before the download completed"); })]);
    await expect(contender.installPack(fixture.pack.id)).rejects.toMatchObject({ code: "QUEUE_SATURATED", retryable: true });
    expect(fastFetch).not.toHaveBeenCalled();
  } finally { proceed.resolve(); }
  await install;
  expect(await readdir(join(scratch.path, fixture.pack.id))).toEqual([fixture.pack.version]);
});

it("reclaims a stale installer lock after a real child process is killed", async () => {
  const fixture = packFixture();
  const parent = join(scratch.path, fixture.pack.id);
  await mkdir(parent);
  const worker = fork(new URL("./fixtures/hold-install-lock.mjs", import.meta.url), [join(parent, ".install.lock")],
    { stdio: ["ignore", "ignore", "ignore", "ipc"] });
  const closed = once(worker, "exit");
  try {
    const [pid] = await Promise.race([once(worker, "message"), closed.then(() => { throw new Error("Lock holder exited"); })]);
    expect(pid).toBe(worker.pid);
    worker.kill("SIGKILL");
    await closed;
    const store = new ModelPackStore(packConfig(scratch.path), { catalog: [fixture.pack], fetcher: localDownload(fixture) });
    await expect(store.installPack(fixture.pack.id)).resolves.toMatchObject({ modelId: fixture.pack.id });
    expect(await readdir(parent)).toEqual([fixture.pack.version]);
  } finally { worker.kill(); await closed; }
});

it.each(["oversize", "short", "digest", "tokenizer"])("keeps a prior version valid after a failed %s download", async (mode) => {
  const prior = packFixture("fixture", "1.0.0");
  const next = packFixture();
  const config = packConfig(scratch.path);
  const installed = new ModelPackStore(config, { catalog: [prior.pack], fetcher: localDownload(prior) });
  await installed.installPack(prior.pack.id);
  const store = new ModelPackStore(config, { catalog: [next.pack], fetcher: async (url) => {
    if (mode === "tokenizer") {
      if (String(url).endsWith("/tokenizer.json")) return new Response("invalid");
      return localDownload(next)(url);
    }
    const length = next.bytes.byteLength + (mode === "oversize" ? 1 : mode === "short" ? -1 : 0);
    return new Response(new ReadableStream({ start(ctrl) {
      ctrl.enqueue(new Uint8Array(1));
      ctrl.enqueue(new Uint8Array(length - 1));
      ctrl.close();
    } }));
  } });
  await expect(store.installPack(next.pack.id)).rejects.toMatchObject({ code: "MODEL_INTEGRITY_FAILED" });
  await expect(installed.loadVerifiedPack(prior.pack.id)).resolves.toMatchObject({ bytes: prior.bytes });
  await expect(store.loadVerifiedPack(next.pack.id)).rejects.toMatchObject({ code: "MODEL_NOT_INSTALLED" });
  expect(await readdir(join(scratch.path, next.pack.id))).toEqual([prior.pack.version]);
});

it("refuses provisioning in an explicit directory and performs read-only verification and status", async () => {
  const fixture = packFixture();
  await writeFlatPack(scratch.path, fixture);
  const files = await readdir(scratch.path);
  const snapshot = () => Promise.all(files.map(async (name) => {
    const stat = await lstat(join(scratch.path, name));
    return { inode: stat.ino, mtime: stat.mtimeMs, ctime: stat.ctimeMs, mode: stat.mode, size: stat.size };
  }));
  const before = await snapshot();
  if (process.platform !== "win32") await chmod(scratch.path, 0o500);
  const fetcher = vi.fn(localDownload(fixture));
  const store = new ModelPackStore(packConfig(scratch.path, true), { catalog: [fixture.pack], fetcher });
  try {
    await expect(store.installPack(fixture.pack.id)).rejects.toMatchObject({ code: "ACCESS_DENIED" });
    await expect(store.loadVerifiedPack(fixture.pack.id)).resolves.toMatchObject({ bytes: fixture.bytes });
    const status = await store.inspect();
    expect(status).toMatchObject({ offlineReady: true, cacheLocationKind: "custom", installedModels: [{ integrity: "verified" }] });
    expect(JSON.stringify(status)).not.toContain(scratch.path);
    expect(await readdir(scratch.path)).toEqual(files);
    expect(await snapshot()).toEqual(before);
    expect(fetcher).not.toHaveBeenCalled();
  } finally { if (process.platform !== "win32") await chmod(scratch.path, 0o700); }
});

it("never provisions on a managed offline configuration or a redirect", async () => {
  const fixture = packFixture();
  const fetcher = vi.fn(async () => Object.defineProperty(new Response("x"), "redirected", { value: true }));
  const config = packConfig(scratch.path);
  const offline = new ModelPackStore({ ...config, offline: true }, { catalog: [fixture.pack], fetcher });
  await expect(offline.installPack(fixture.pack.id)).rejects.toMatchObject({ code: "ACCESS_DENIED" });
  expect(fetcher).not.toHaveBeenCalled();
  await expect(access(join(scratch.path, fixture.pack.id))).rejects.toMatchObject({ code: "ENOENT" });
  const online = new ModelPackStore(config, { catalog: [fixture.pack], fetcher });
  await expect(online.installPack(fixture.pack.id)).rejects.toMatchObject({ code: "MODEL_INTEGRITY_FAILED" });
  expect(fetcher).toHaveBeenCalledOnce();
});

it("fails closed on tampered assets, an altered manifest and a symlinked model", async () => {
  const fixture = packFixture();
  await writeFlatPack(scratch.path, fixture);
  const store = new ModelPackStore(packConfig(scratch.path, true), { catalog: [fixture.pack] });
  const path = join(scratch.path, fixture.pack.manifest.filename);
  await writeFile(path, Buffer.alloc(fixture.bytes.length));
  await expect(store.loadVerifiedPack(fixture.pack.id)).rejects.toMatchObject({ code: "MODEL_INTEGRITY_FAILED" });
  expect((await store.inspect()).installedModels[0].integrity).toBe("failed");
  await writeFlatPack(scratch.path, fixture);
  await writeFile(join(scratch.path, "model_manifest.json"), JSON.stringify({ ...fixture.pack.manifest, maxTokens: 4096 }));
  await expect(store.loadVerifiedPack(fixture.pack.id)).rejects.toMatchObject({ code: "MODEL_INTEGRITY_FAILED" });
  const nested = join(scratch.path, "nested");
  await writeFlatPack(nested, fixture);
  await writeFlatPack(scratch.path, fixture);
  await rename(path, join(scratch.path, "moved.onnx"));
  await symlink(join(nested, fixture.pack.manifest.filename), path, "file");
  await expect(store.loadVerifiedPack(fixture.pack.id)).rejects.toMatchObject({ code: "MODEL_INTEGRITY_FAILED" });
  expect((await store.inspect()).installedModels[0].integrity).toBe("failed");
  await symlink(nested, join(scratch.path, "link"), "dir");
  await expect(new ModelPackStore(packConfig(join(scratch.path, "link"), true), { catalog: [fixture.pack] })
    .loadVerifiedPack(fixture.pack.id)).rejects.toMatchObject({ code: "MODEL_INTEGRITY_FAILED" });
});

it("inspects assets in bounded chunks and detects short, long and same-size corrupt files", async () => {
  const chunkBytes = 64 * 1024;
  const fixture = packFixture("inspect", "1.1.0", Buffer.alloc(3 * chunkBytes + 11, 0x4d));
  await writeFlatPack(scratch.path, fixture);
  const path = join(scratch.path, fixture.pack.manifest.filename);
  const store = new ModelPackStore(packConfig(scratch.path, true), { catalog: [fixture.pack] });
  const expectIntegrity = async (status: "verified" | "failed") => {
    const allocate = vi.spyOn(Buffer, "allocUnsafe");
    const concat = vi.spyOn(Buffer, "concat");
    try {
      expect((await store.inspect()).installedModels[0].integrity).toBe(status);
      expect(allocate.mock.calls.every(([size]) => size <= chunkBytes)).toBe(true);
      expect(concat.mock.calls.every(([chunks]) => chunks.reduce((sum, chunk) => sum + chunk.length, 0) <= chunkBytes))
        .toBe(true);
    } finally {
      allocate.mockRestore();
      concat.mockRestore();
    }
  };

  await expectIntegrity("verified");
  await writeFile(path, fixture.bytes.subarray(1));
  await expectIntegrity("failed");
  await writeFile(path, Buffer.concat([fixture.bytes, Buffer.from([0x4d])]));
  await expectIntegrity("failed");
  await writeFile(path, Buffer.alloc(fixture.bytes.length, 0x4e));
  await expectIntegrity("failed");
});
