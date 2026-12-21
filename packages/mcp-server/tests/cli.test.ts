import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { basename, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";
import { readerOnnx } from "./fixtures/reader-onnx.js";
import { expectSchema } from "./frozen-schemas.js";
import { packFixture, tempDirectory, writeFlatPack } from "./helpers.js";
import { rssFor } from "./stdio.js";

const pack = packFixture("32m-tech-en", "1.1.0", readerOnnx([8, 0, 0, 0], 320));
const sentinel = "sentinel.private@example.test";
const resume = `I have worked in software engineering for several years and built Python Kubernetes services.\n${sentinel}`;
const job = "We are hiring an engineer to develop software with Python and Kubernetes.\nRequirements\n- Experience with Python";
const german = "Ich arbeite in der Entwicklung und habe in den letzten Jahren mit dem Team an vielen Projekten gearbeitet.";
const bin = fileURLToPath(new URL("../dist/localats-cli.js", import.meta.url));
const preload = fileURLToPath(new URL("./fixtures/stdio-preload.mjs", import.meta.url));
const cliMatrixTimeout = 20_000;

let scratch: Awaited<ReturnType<typeof tempDirectory>>;
let models: string, candidates: string, source: string, jobPath: string;

beforeEach(async () => {
  scratch = await tempDirectory();
  models = join(scratch.path, "pack");
  candidates = join(scratch.path, "candidates");
  source = join(candidates, "private-resume.txt");
  jobPath = join(scratch.path, "private-job.txt");
  await mkdir(candidates);
  await Promise.all([writeFile(source, resume), writeFile(jobPath, job), writeFlatPack(models, pack)]);
});
afterEach(async () => { await scratch.close(); });

function env(extra: NodeJS.ProcessEnv = {}) {
  return { ...process.env, NODE_OPTIONS: "", LOCALATS_TEST_CATALOG: JSON.stringify([pack.pack]),
    LOCALATS_TEST_DOWNLOADS: models, LOCALATS_TEST_PARSER_PROBE: "", XDG_CACHE_HOME: scratch.path,
    LOCALATS_MODEL_DIR: undefined, LOCALATS_MODEL_BASE_URL: undefined, LOCALATS_OFFLINE: undefined,
    LOCALATS_ORT_THREADS: "1", ...extra };
}

function cli(args: string[], extra?: NodeJS.ProcessEnv) {
  const result = spawnSync(process.execPath, ["--import", preload, bin, ...args],
    { encoding: "utf8", env: env(extra), timeout: 8000, maxBuffer: 2 * 1024 * 1024 });
  if (result.error) throw result.error;
  expect(result.signal).toBeNull();
  return result;
}

function receipt(args: string[], code: number, schema: string, extra?: NodeJS.ProcessEnv) {
  const result = cli([...args, "--json"], extra);
  expect(result.status, result.stdout).toBe(code);
  expect(result.stderr).toBe("");
  expect(result.stdout).not.toContain(scratch.path);
  const parsed = JSON.parse(result.stdout);
  expectSchema(parsed, schema);
  return parsed;
}

function failure(args: string[], code: string, extra?: NodeJS.ProcessEnv) {
  const parsed = receipt(args, 1, "tool-error-v1", extra);
  expect(parsed).toMatchObject({ code });
  expect(JSON.stringify(parsed)).not.toContain(sentinel);
}

const grant = () => ["--allow-dir", scratch.path];
const custom = () => ["--model-dir", models];
const audit = () => ["audit", source, jobPath, ...custom()];
const triage = (dir = candidates) => ["triage", dir, jobPath, ...custom()];
const install = ["model", "install", "--model-base-url", "https://models.example.test/packs"];

it("opens help cleanly and sanitizes invalid arguments in both output modes", () => {
  for (const args of [["--help"], ["audit", "-h"], ["model", "install", "--help"]]) {
    const result = cli(args);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("Usage: localats");
    expect(result.stderr).toBe("");
  }
  failure(["--unknown-option", sentinel], "PARSE_FAILED");
  const result = cli(["audit", source, jobPath, "--unknown-option", sentinel]);
  expect(result.status).toBe(1);
  expect(result.stdout).toBe("");
  expect(result.stderr).not.toContain(sentinel);
  expect(result.stderr).not.toContain(scratch.path);
}, cliMatrixTimeout);

it("derives audit exits from native inference and checks the quote grant", async () => {
  const args = [...audit(), ...grant(), "--policy", "balanced", "--date", "2024-02-29", "--offline", "--ort-threads", "1"];
  const summary = receipt(args, 0, "tool-audit-v1");
  expect(summary).toMatchObject({
    kind: "summary", privacyApplied: true, score: { verdict: "Strong Match" }, evaluationDate: "2024-02-29",
  });
  expect(JSON.stringify(summary)).not.toContain(sentinel);
  failure(audit(), "ACCESS_DENIED");
  failure([...args, "--include-quotes"], "DISCLOSURE_DENIED");
  expect(receipt([...args, "--allow-document-text", "--include-quotes"], 0, "tool-audit-v1")).toMatchObject({
    kind: "full", privacyApplied: false,
  });
  const human = cli([...args, "--allow-document-text", "--include-quotes"]);
  expect(human.status).toBe(0);
  expect(human.stdout).toMatch(/^Strong Match \(\d+%\)\.\n$/);
  expect(human.stdout).not.toContain(sentinel);
  expect(human.stdout).not.toContain(scratch.path);

  const weak = packFixture("32m-tech-en", "1.1.0", readerOnnx([0, 0, 0, 8], 320));
  await writeFlatPack(models, weak);
  expect(receipt(args, 2, "tool-audit-v1", { LOCALATS_TEST_CATALOG: JSON.stringify([weak.pack]) }))
    .toMatchObject({ score: { verdict: "Not Strong Match" } });
}, cliMatrixTimeout);

it("honors deterministic language, segment, model and real-calendar stops", async () => {
  const args = [...audit(), ...grant()];
  failure([...args, "--segment", "legal"], "UNSUPPORTED_SEGMENT");
  failure([...args, "--model", "localats-v1-unknown"], "UNSUPPORTED_MODEL");
  failure([...args, "--date", "2026-02-29"], "PARSE_FAILED");
  const fallback = receipt([...args, "--segment", "legal", "--allow-fallback", "--language", "en", "--model", pack.pack.id],
    0, "tool-audit-v1");
  expect(fallback.routing).toMatchObject({ fallbackUsed: true });
  await writeFile(source, german);
  failure(args, "UNSUPPORTED_LANGUAGE_PAIR");
  await writeFile(jobPath, german);
  failure(args, "UNSUPPORTED_LANGUAGE");
}, cliMatrixTimeout);

it("reports clean, partial, and completely failed batches through the same DTO", async () => {
  const args = [...triage(), ...grant(), "--top-k", "1", "--summary-only", "--redact-pii"];
  const other = join(candidates, "second.txt");
  await writeFile(other, "We have worked in software engineering on our Python services for several years.");
  expect(receipt(args, 0, "tool-triage-v1")).toMatchObject({
    privacyApplied: true, candidates: [{ candidateId: "cand_001" }], errors: [],
  });
  failure(triage(), "ACCESS_DENIED");
  failure([...args, "--no-summary-only"], "DISCLOSURE_DENIED");
  const disclosed = receipt([...args, "--allow-document-text", "--no-summary-only", "--no-redact-pii"], 0, "tool-triage-v1");
  expect(disclosed).toMatchObject({ privacyApplied: false, candidates: [{ filename: basename(source) }] });
  const human = cli([...args, "--allow-document-text", "--no-summary-only", "--no-redact-pii"]);
  expect(human.stdout).not.toContain(basename(source));

  await writeFile(other, german);
  expect(receipt(args, 2, "tool-triage-v1")).toMatchObject({
    candidates: [{ candidateId: "cand_001" }], errors: [{ candidateId: "cand_002", error: { code: "UNSUPPORTED_LANGUAGE_PAIR" } }],
  });
  await writeFile(source, german);
  expect(receipt(args, 1, "tool-triage-v1")).toMatchObject({ candidates: [], errors: [{}, {}] });
  const empty = join(scratch.path, "empty");
  await mkdir(empty);
  expect(receipt([...triage(empty), ...grant()], 0, "tool-triage-v1")).toMatchObject({ candidates: [], errors: [] });
}, cliMatrixTimeout);

it("requires folder access and exposes extracted text only with an explicit grant in JSON", () => {
  const args = ["extract", source, ...grant()];
  failure(["extract", source, "--diagnostics-only"], "ACCESS_DENIED");
  failure(args, "DISCLOSURE_DENIED");
  const diagnostics = receipt([...args, "--diagnostics-only"], 0, "tool-extract-v1");
  expect(diagnostics).toMatchObject({ format: "txt" });
  expect(diagnostics).not.toHaveProperty("text");
  const full = receipt([...args, "--allow-document-text"], 0, "tool-extract-v1");
  expect(full.text).toContain(sentinel);
  const human = cli([...args, "--allow-document-text"]);
  expect(human.status).toBe(0);
  expect(human.stdout).not.toContain(sentinel);
  expect(human.stdout).not.toContain(scratch.path);
}, cliMatrixTimeout);

it("distinguishes verified, missing and corrupt packs without leaking their location", async () => {
  const args = ["model-status", ...custom(), "--offline"];
  const ready = receipt(args, 0, "tool-model-status-v1");
  expect(ready).toMatchObject({ offlineReady: true, cacheLocationKind: "custom", installedModels: [{ integrity: "verified" }] });
  expectSchema(ready.availableModels, "model-catalog-v1");
  expect(receipt(["model-status"], 2, "tool-model-status-v1")).toMatchObject({ offlineReady: false });
  await writeFile(join(models, pack.pack.manifest.filename), Buffer.alloc(pack.bytes.length));
  expect(receipt(args, 1, "tool-model-status-v1")).toMatchObject({ offlineReady: false, installedModels: [{ integrity: "failed" }] });
}, cliMatrixTimeout);

it("installs a verified pack through the HTTPS download boundary and refuses offline or read-only provisioning", async () => {
  failure([...install, "--offline"], "ACCESS_DENIED");
  failure([...install, ...custom()], "ACCESS_DENIED");
  failure(install, "ACCESS_DENIED", { LOCALATS_OFFLINE: "1" });
  failure(["model", "install", "--model-base-url", "http://models.example.test/packs"], "PARSE_FAILED");
  failure(["model install", pack.pack.id], "PARSE_FAILED");
  expect(receipt(["model-status"], 2, "tool-model-status-v1")).toMatchObject({ offlineReady: false });

  // The test supplies synthetic weights and their pinned digest for the default pack ID.
  const weights = join(models, pack.pack.manifest.filename);
  await writeFile(weights, Buffer.alloc(pack.bytes.length));
  failure(install, "MODEL_INTEGRITY_FAILED");
  await writeFile(weights, pack.bytes);
  expect(receipt(install, 0, "tool-model-status-v1")).toMatchObject({
    offlineReady: true, cacheLocationKind: "default", installedModels: [{ modelId: pack.pack.id, integrity: "verified" }],
  });
  const managed = join(scratch.path, "localats", "models", pack.pack.id, pack.pack.version);
  expect(await readFile(join(managed, pack.pack.manifest.filename))).toEqual(pack.bytes);
  expect(receipt(["model-status", "--offline"], 0, "tool-model-status-v1")).toMatchObject({ offlineReady: true });
}, cliMatrixTimeout);

it.skipIf(process.platform === "win32")("cancels on SIGTERM, disposes the parser child and returns sanitized JSON", async () => {
  await writeFile(source, "hang");
  const child = spawn(process.execPath, ["--import", preload, bin, "extract", source, ...grant(),
    "--diagnostics-only", "--json"], { env: env({ LOCALATS_TEST_PARSER_PROBE: "1" }), stdio: ["ignore", "pipe", "pipe"] });
  const closed = once(child, "close");
  let output = "", stderr = "";
  child.stdout.setEncoding("utf8").on("data", (text: string) => { output += text; });
  child.stderr.setEncoding("utf8").on("data", (text: string) => { stderr += text; });
  try {
    const started = Date.now();
    let parser: number | undefined;
    while (!parser && Date.now() - started < 2500) {
      parser = rssFor(child.pid!).children[0]?.pid;
      if (!parser) await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(parser).toBeDefined();
    child.kill("SIGTERM");
    expect(await closed).toEqual([1, null]);
    expect(stderr).toBe("");
    const result = JSON.parse(output);
    expectSchema(result, "tool-error-v1");
    expect(result).toMatchObject({ code: "CANCELLED" });
    expect(() => process.kill(parser!, 0)).toThrow(expect.objectContaining({ code: "ESRCH" }));
  } finally {
    if (child.exitCode === null) child.kill("SIGKILL");
    await closed;
  }
});

it("packs both npm packages with their built public entry points and only expected files", async () => {
  const dirs = [
    [new URL("../../sdk-ts/", import.meta.url), ["index", "browser", "node", "rules", "worker", "ingest/index", "catalog/index"]],
    [new URL("../", import.meta.url), ["localats-cli", "server-cli", "service", "parser-worker", "inference-worker"]],
  ] as const;
  for (const [url, entries] of dirs) {
    const cwd = fileURLToPath(url);
    const result = spawnSync("npm", ["pack", "--json", "--offline", "--pack-destination", scratch.path],
      { encoding: "utf8", cwd, timeout: 12_000 });
    if (result.error) throw result.error;
    expect(result.status, result.stderr).toBe(0);
    const [archive] = JSON.parse(result.stdout);
    expect(archive.version).toBe("1.1.3");
    expect((await stat(join(scratch.path, archive.filename))).size).toBe(archive.size);
    expect(archive.size).toBeLessThan(2_000_000);
    const files = new Map<string, { mode: number }>(archive.files.map((file: { path: string; mode: number }) => [file.path, file]));
    const builtFiles = (await readdir(join(cwd, "dist"), { recursive: true, withFileTypes: true }))
      .filter((entry) => entry.isFile())
      .map((entry) => relative(cwd, join(entry.parentPath, entry.name)).split(sep).join("/"));
    expect([...files.keys()].filter((file) => file.startsWith("dist/")).sort()).toEqual(builtFiles.sort());
    for (const file of ["LICENSE", "package.json", ...entries.flatMap((entry) => [`dist/${entry}.js`, `dist/${entry}.d.ts`])]) {
      expect(files.has(file), file).toBe(true);
    }
    if (archive.name === "@cognical/localats-mcp") {
      expect(files.get("dist/localats-cli.js")!.mode & 0o111).toBe(0o111);
      expect(files.get("dist/server-cli.js")!.mode & 0o111).toBe(0o111);
      expect(files.has("README.md")).toBe(true);
    }
    expect([...files.keys()].filter((file) => !file.startsWith("dist/"))).toEqual(
      [...files.keys()].filter((file) => ["LICENSE", "package.json", "README.md"].includes(file)),
    );
  }
}, 15_000);
