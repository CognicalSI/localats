import { execFileSync } from "node:child_process";
import { access, link, mkdir, open, realpath, stat, symlink, truncate, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { parseConfig } from "../dist/config.js";
import { MAX_FILE_BYTES, SafeFileReader } from "../dist/file-broker.js";
import { readBounded } from "../dist/local-path.js";
import { tempDirectory } from "./helpers.js";

let scratch: Awaited<ReturnType<typeof tempDirectory>>;
let root: string, other: string, reader: SafeFileReader;
beforeEach(async () => {
  scratch = await tempDirectory();
  root = join(scratch.path, "allowed");
  other = join(scratch.path, "allowed-sibling");
  await Promise.all([mkdir(root), mkdir(other)]);
  reader = new SafeFileReader(await parseConfig(["--allow-dir", root], {}, scratch.path));
});
afterEach(async () => { await scratch.close(); });

it("denies all paths without an operator grant", async () => {
  const path = join(root, "resume.txt");
  await writeFile(path, "private content");
  const denied = new SafeFileReader(await parseConfig([], {}, scratch.path));
  await expect(denied.readFile(path)).rejects.toMatchObject({ code: "ACCESS_DENIED" });
  await expect(denied.scanDirectory(root)).rejects.toMatchObject({ code: "ACCESS_DENIED" });
});

it("reads regular files inside the grant and rejects prefix siblings, traversal and unsafe path syntax", async () => {
  const path = join(root, "resume.txt");
  await writeFile(path, "inside");
  await writeFile(join(other, "secret.txt"), "outside");
  expect(await reader.readFile("allowed/resume.txt")).toEqual({ bytes: Buffer.from("inside"), filename: "resume.txt" });
  for (const unsafePath of [join(other, "secret.txt"), "allowed/../allowed-sibling/secret.txt", "x\0y",
    "//server/share", "\\\\server\\share", "\\\\.\\device", `${path}:stream`]) {
    try { await reader.readFile(unsafePath); throw new Error("unexpected read"); }
    catch (error) {
      expect(error).toMatchObject({ code: "ACCESS_DENIED" });
      expect(JSON.stringify(error)).not.toContain("secret.txt");
    }
  }
});

it("rejects symlinks at the file, directory and parent levels, including a same-root link", async () => {
  await writeFile(join(other, "outside.txt"), "outside");
  await writeFile(join(root, "inside.txt"), "inside");
  await symlink(join(root, "inside.txt"), join(root, "alias.txt"));
  await symlink(other, join(root, "subdir"));
  await expect(reader.readFile(join(root, "alias.txt"))).rejects.toMatchObject({ code: "ACCESS_DENIED" });
  await expect(reader.readFile(join(root, "subdir", "outside.txt"))).rejects.toMatchObject({ code: "ACCESS_DENIED" });
  await expect(reader.scanDirectory(join(root, "subdir"))).rejects.toMatchObject({ code: "ACCESS_DENIED" });
});

it("accepts the granted path through a symlinked ancestor and rejects leaf grants and links inside it", async () => {
  const parent = join(scratch.path, "parent");
  const alias = join(scratch.path, "alias");
  const granted = join(parent, "resumes");
  const requested = join(alias, "resumes");
  await mkdir(granted, { recursive: true });
  await symlink(parent, alias, "dir");
  await writeFile(join(granted, "alice.txt"), "inside");

  const aliasedReader = new SafeFileReader(await parseConfig(["--allow-dir", requested], {}, scratch.path));
  const canonical = await realpath(granted);
  await expect(aliasedReader.readFile(join(requested, "alice.txt"))).resolves
    .toEqual({ bytes: Buffer.from("inside"), filename: "alice.txt" });
  await expect(aliasedReader.scanDirectory(requested)).resolves.toEqual([join(canonical, "alice.txt")]);
  await expect(aliasedReader.readFile(join(canonical, "alice.txt"))).resolves.toMatchObject({ filename: "alice.txt" });

  await symlink(join(granted, "alice.txt"), join(granted, "linked.txt"), "file");
  await symlink(granted, join(granted, "linked-dir"), "dir");
  await expect(aliasedReader.readFile(join(requested, "linked.txt"))).rejects.toMatchObject({ code: "ACCESS_DENIED" });
  await expect(aliasedReader.readFile(join(requested, "linked-dir", "alice.txt"))).rejects.toMatchObject({ code: "ACCESS_DENIED" });
  await expect(parseConfig(["--allow-dir", join(requested, "linked-dir")], {}, scratch.path)).rejects
    .toMatchObject({ code: "ACCESS_DENIED" });
  await expect(parseConfig(["--allow-dir", alias], {}, scratch.path)).rejects.toMatchObject({ code: "ACCESS_DENIED" });

  await mkdir(join(other, "resumes"));
  await writeFile(join(other, "resumes", "alice.txt"), "outside");
  await unlink(alias);
  await symlink(other, alias, "dir");
  await expect(aliasedReader.readFile(join(requested, "alice.txt"))).rejects.toMatchObject({ code: "ACCESS_DENIED" });
});

it("rejects hard links by default and supports explicit operator opt-in", async () => {
  await writeFile(join(other, "outsider.txt"), "content");
  const alias = join(root, "hard.txt");
  await link(join(other, "outsider.txt"), alias);
  await expect(reader.readFile(alias)).rejects.toMatchObject({ code: "ACCESS_DENIED" });
  const optIn = new SafeFileReader(await parseConfig(["--allow-dir", root, "--allow-hard-links"], {}, scratch.path));
  await expect(optIn.readFile(alias)).resolves.toMatchObject({ bytes: Buffer.from("content") });
});

it.skipIf(process.platform === "win32")("rejects FIFOs and directories without blocking", async () => {
  const fifo = join(root, "pipe.txt");
  execFileSync("mkfifo", [fifo], { stdio: "ignore" });
  await expect(reader.readFile(fifo)).rejects.toMatchObject({ code: "ACCESS_DENIED" });
  await expect(reader.readFile(root)).rejects.toMatchObject({ code: "ACCESS_DENIED" });
});

it("rejects files larger than 25 MiB and bounds reads on the original descriptor after a file grows", async () => {
  const path = join(root, "large.txt");
  await writeFile(path, "small");
  const handle = await open(path, "r");
  try {
    const before = await handle.stat();
    await truncate(path, MAX_FILE_BYTES + 1);
    expect((await stat(path)).ino).toBe(before.ino);
    await expect(readBounded(handle, MAX_FILE_BYTES, "FILE_LIMIT_EXCEEDED")).rejects
      .toMatchObject({ code: "FILE_LIMIT_EXCEEDED" });
  } finally { await handle.close(); }
  await expect(reader.readFile(path)).rejects.toMatchObject({ code: "FILE_LIMIT_EXCEEDED" });
});

it("accepts 100 eligible files in deterministic order and rejects the next", async () => {
  await Promise.all(Array.from({ length: 100 }, (_, index) => writeFile(join(root, `resume-${index}.TXT`), "")));
  const found = await reader.scanDirectory(root);
  expect(found).toHaveLength(100);
  expect(found).toEqual([...found].sort());
  await writeFile(join(root, "extra.pdf"), "");
  await expect(reader.scanDirectory(root)).rejects.toMatchObject({ code: "BATCH_LIMIT_EXCEEDED" });
});

it("bounds all examined entries, including ineligible names", async () => {
  for (let index = 0; index < 500; index++) await writeFile(join(root, `item-${index}.data`), "");
  await expect(reader.scanDirectory(root)).resolves.toEqual([]);
  await writeFile(join(root, "extra.data"), "");
  await expect(reader.scanDirectory(root)).rejects.toMatchObject({ code: "BATCH_LIMIT_EXCEEDED" });
  await expect(access(join(root, "extra.data"))).resolves.toBeUndefined();
});
