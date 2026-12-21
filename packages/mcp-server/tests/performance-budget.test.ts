import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { packFixture, tempDirectory, writeFlatPack } from "./helpers.js";
import { readerOnnx } from "./fixtures/reader-onnx.js";
import { rssFor, Stdio } from "./stdio.js";

it("lists the tools without starting children or importing PDF or ONNX in the parent", async () => {
  const scratch = await tempDirectory();
  // The preload rejects heavy imports. The packed-artifact qualification
  // measures cold startup independently of Vitest worker scheduling.
  const server = new Stdio(["--model-dir", scratch.path]);
  try {
    expect(await server.list()).toHaveLength(4);
    if (process.platform !== "win32") {
      const resident = rssFor(server.pid);
      expect(resident.parentKiB).toBeGreaterThan(0);
      expect(resident.children).toEqual([]);
    }
    expect(server.stderr).toBe("");
    expect(server.invalidLines).toBe(0);
  } finally {
    try { expect(await server.eof()).toEqual([0, null]); }
    finally { await scratch.close(); }
  }
});

it.skipIf(process.platform === "win32")("measures separate parent, parser and native inference RSS after warm-up", async () => {
  const scratch = await tempDirectory();
  const models = join(scratch.path, "pack");
  const documents = join(scratch.path, "documents");
  const resume = join(documents, "example.txt");
  const fixture = packFixture("rss", "1.1.0", readerOnnx([8, 0, 0, 0]));
  await mkdir(documents);
  await writeFile(resume, "I worked with Python and Kubernetes in software development for our engineering team.");
  await writeFlatPack(models, fixture);
  const server = new Stdio(["--model-dir", models, "--allow-dir", documents, "--ort-threads", "1"], { catalog: [fixture.pack] });
  try {
    await server.list();
    expect((await server.call("extract_document", { file_path: resume, diagnostics_only: true })).isError).toBeUndefined();
    const parsed = rssFor(server.pid);
    expect(parsed.children).toHaveLength(1);
    expect((await server.call("audit_resume", {
      resume_path: resume, job_description: "We are hiring an engineer to develop software with Python and Kubernetes.\nRequirements\n- Experience with Python",
    })).isError).toBeUndefined();
    const warm = rssFor(server.pid);
    expect(warm.children).toHaveLength(2);
    expect(warm.parentKiB).toBeGreaterThan(0);
    const parserId = parsed.children[0].pid;
    const parserKiB = warm.children.find(({ pid }) => pid === parserId)?.rssKiB;
    const inferenceKiB = warm.children.find(({ pid }) => pid !== parserId)?.rssKiB;
    expect(parserKiB).toBeGreaterThan(0);
    expect(inferenceKiB).toBeGreaterThan(0);
    console.info(JSON.stringify({ stage: "warm", platform: process.platform, arch: process.arch,
      parentKiB: warm.parentKiB, parserKiB, inferenceKiB }));
  } finally {
    try { expect(await server.eof()).toEqual([0, null]); }
    finally { await scratch.close(); }
  }
}, 15_000);
