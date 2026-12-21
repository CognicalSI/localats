import { availableParallelism, homedir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { access, mkdir, realpath, symlink } from "node:fs/promises";
import { httpsBaseUrl, parseConfig } from "../dist/config.js";
import { tempDirectory } from "./helpers.js";

let scratch: Awaited<ReturnType<typeof tempDirectory>>;
beforeEach(async () => { scratch = await tempDirectory(); });
afterEach(async () => { await scratch.close(); });

it("defaults to no access or disclosure and uses the platform thread limit", async () => {
  const config = await parseConfig([], {}, scratch.path);
  expect(config).toMatchObject({
    allowedRoots: [], allowDocumentText: false, allowHardLinks: false, offline: false, cacheLocationKind: "default",
    ortThreads: Math.min(4, availableParallelism()), modelDirectory: join(homedir(), ".cache", "localats", "models"),
  });
});

it("prefers CLI flags and resolves grants to physical folders", async () => {
  await mkdir(join(scratch.path, "parent", "one"), { recursive: true });
  await mkdir(join(scratch.path, "two"));
  await symlink(join(scratch.path, "parent"), join(scratch.path, "alias"), "dir");
  const physical = await realpath(scratch.path);
  const config = await parseConfig([
    "--allow-dir", "alias/one", "--allow-dir", "two", "--allow-document-text", "--allow-hard-links",
    "--ort-threads", "2", "--no-offline", "--model-base-url", "https://cli.example.test/packs",
  ], { LOCALATS_OFFLINE: "1", LOCALATS_ORT_THREADS: "9", XDG_CACHE_HOME: scratch.path,
    LOCALATS_MODEL_BASE_URL: "https://env.example.test" }, scratch.path);
  expect(config).toMatchObject({
    allowedRoots: [
      { requestedPath: join(scratch.path, "alias", "one"), canonicalPath: join(physical, "parent", "one") },
      { requestedPath: join(scratch.path, "two"), canonicalPath: join(physical, "two") },
    ],
    allowDocumentText: true, allowHardLinks: true,
    ortThreads: 2, offline: false, modelDirectory: join(scratch.path, "localats", "models"),
    modelBaseUrl: "https://cli.example.test/packs/",
  });
  await expect(access(config.modelDirectory)).rejects.toMatchObject({ code: "ENOENT" });
});

it("makes both CLI and environment model directories offline and read-only", async () => {
  const env = { LOCALATS_MODEL_DIR: "from-env", LOCALATS_OFFLINE: "0" };
  await expect(parseConfig([], env, scratch.path)).resolves.toMatchObject({
    modelDirectory: join(scratch.path, "from-env"), cacheLocationKind: "custom", offline: true,
  });
  await expect(parseConfig(["--model-dir", "from-cli", "--no-offline"], env, scratch.path)).resolves.toMatchObject({
    modelDirectory: join(scratch.path, "from-cli"), cacheLocationKind: "custom", offline: true,
  });
});

it("rejects invalid options and invalid grants without revealing their value", async () => {
  await expect(parseConfig(["--secret-option"], {}, scratch.path)).rejects.toMatchObject({ code: "ACCESS_DENIED" });
  await expect(parseConfig(["--allow-dir", "private-missing"], {}, scratch.path)).rejects.not.toThrow(/private-missing/);
  await expect(parseConfig(["--ort-threads", "1.5"], {}, scratch.path)).rejects.toThrow("positive 32-bit");
  await expect(parseConfig([], { LOCALATS_OFFLINE: "maybe" }, scratch.path)).rejects.toThrow("0 or 1");
});

it.each(["http://example.test", "https://user@example.test", "https://@example.test",
  "https://example.test?", "https://example.test#fragment", " https://example.test"])("rejects model URL %s", (url) => {
  expect(() => httpsBaseUrl(url)).toThrow("must be HTTPS");
});
