import { afterEach, beforeEach, expect, it } from "vitest";
import { LocalAtsEngine } from "../dist/inference-supervisor.js";
import { ModelPackStore } from "../dist/pack-store.js";
import { localDownload, packConfig, packFixture, tempDirectory } from "./helpers.js";
import { readerOnnx } from "./fixtures/reader-onnx.js";

const input = { resume: "Experience\nEngineer | Jan 2017 - Dec 2023\nBuilt Python pipelines.",
  jobDescription: "Requirements\n- 8 years of experience\n- Experience with Python", evaluationDate: "2026-12-18" };
let scratch: Awaited<ReturnType<typeof tempDirectory>>;
beforeEach(async () => { scratch = await tempDirectory(); });
afterEach(async () => { await scratch.close(); });

it("runs native CPU inference and serializes verified A to B to A model switches", async () => {
  const a = packFixture("a", "1.1.0", readerOnnx([8, 0, 0, 0]));
  const b = packFixture("b", "1.1.0", readerOnnx([0, 0, 0, 8]));
  const config = { ...packConfig(scratch.path), ortThreads: 1 };
  const catalog = [a.pack, b.pack];
  for (const fixture of [a, b]) {
    const store = new ModelPackStore(config, { catalog, fetcher: localDownload(fixture) });
    await store.installPack(fixture.pack.id);
  }
  const engine = new LocalAtsEngine(config, { catalog });
  try {
    expect(engine.activeSession).toBeNull();
    const reports = await Promise.all([
      engine.audit(a.pack.id, input),
      engine.audit(b.pack.id, input),
      engine.audit(a.pack.id, { ...input, policy: "balanced" }),
    ]);
    expect(reports.map((report) => report.model.id)).toEqual([a.pack.id, b.pack.id, a.pack.id]);
    expect(reports.map((report) => report.model.sha256)).toEqual([a.pack.manifest.sha256, b.pack.manifest.sha256, a.pack.manifest.sha256]);
    expect(reports.every((report) => report.model.runtime === "node-cpu")).toBe(true);
    expect(reports[0].findings[0].trace.neuralLabel).toBe("supported");
    expect(reports[1].findings[0].trace.neuralLabel).toBe("contradicted");
    expect(reports[2].score.matchScore).toBeGreaterThan(reports[0].score.matchScore);
    expect(engine.activeSession).toMatchObject({
      modelId: a.pack.id, modelVersion: a.pack.version, modelSha256: a.pack.manifest.sha256,
      tokenizerSha256: a.pack.manifest.tokenizerSha256, executionProfileId: "localats-v1-4096-strict", runtime: "node-cpu",
    });
  } finally { await engine.dispose(); }
  expect(engine.activeSession).toBeNull();
});

it("lazily starts the inference child, captures native output and recovers from a crash", async () => {
  const fixture = packFixture();
  const engine = new LocalAtsEngine({ ...packConfig(scratch.path), ortThreads: 2 }, {
    catalog: [fixture.pack], worker: new URL("./fixtures/inference-probe.mjs", import.meta.url),
  });
  try {
    expect(engine.streamCounts).toEqual({ stdoutBytes: 0, stderrBytes: 0 });
    await expect(engine.audit(fixture.pack.id, { ...input, jobDescription: "crash" })).rejects
      .toMatchObject({ code: "MODEL_INTEGRITY_FAILED", retryable: true });
    expect(engine.activeSession).toBeNull();
    await expect(engine.audit(fixture.pack.id, input)).resolves.toMatchObject({ model: { id: fixture.pack.id } });
    expect(engine.streamCounts).toEqual({
      stdoutBytes: 2 * Buffer.byteLength("inference native output"),
      stderrBytes: 2 * Buffer.byteLength("inference native warning"),
    });
  } finally { await engine.dispose(); }
  await expect(engine.audit(fixture.pack.id, input)).rejects.toMatchObject({ code: "CANCELLED" });
});

it("fails closed when a replacement pack is missing and can reopen the previous verified pack", async () => {
  const a = packFixture("installed", "1.1.0", readerOnnx([8, 0, 0, 0]));
  const b = packFixture("missing", "1.1.0", readerOnnx([0, 0, 0, 8]));
  const config = { ...packConfig(scratch.path), ortThreads: 1 };
  const catalog = [a.pack, b.pack];
  await new ModelPackStore(config, { catalog, fetcher: localDownload(a) }).installPack(a.pack.id);
  const engine = new LocalAtsEngine(config, { catalog });
  try {
    await engine.audit(a.pack.id, input);
    await expect(engine.audit(b.pack.id, input)).rejects.toMatchObject({ code: "MODEL_NOT_INSTALLED" });
    expect(engine.activeSession).toBeNull();
    await expect(engine.audit(a.pack.id, input)).resolves.toMatchObject({ model: { id: a.pack.id } });
  } finally { await engine.dispose(); }
});

it("keeps the resident identity when a switch is cancelled or rejected before dispatch", async () => {
  const a = packFixture("resident");
  const b = packFixture("replacement");
  const engine = new LocalAtsEngine({ ...packConfig(scratch.path), ortThreads: 2 }, {
    catalog: [a.pack, b.pack], worker: new URL("./fixtures/inference-probe.mjs", import.meta.url),
  });
  try {
    await engine.audit(a.pack.id, input);
    const resident = engine.activeSession;
    expect(resident).toMatchObject({ modelId: a.pack.id });
    await expect(engine.audit(b.pack.id, input, AbortSignal.abort())).rejects.toMatchObject({ code: "CANCELLED" });
    expect(engine.activeSession).toEqual(resident);

    const pending = Promise.all(Array.from({ length: 3 }, () => engine.audit(a.pack.id, input)));
    try {
      await expect(engine.audit(b.pack.id, input)).rejects.toMatchObject({ code: "QUEUE_SATURATED" });
      expect(engine.activeSession).toEqual(resident);
    } finally {
      await pending;
    }
  } finally { await engine.dispose(); }
});

it("aborts a running inference and cleanly services a later request", async () => {
  const fixture = packFixture();
  const engine = new LocalAtsEngine({ ...packConfig(scratch.path), ortThreads: 2 }, {
    catalog: [fixture.pack], worker: new URL("./fixtures/inference-probe.mjs", import.meta.url),
  });
  try {
    await engine.audit(fixture.pack.id, input);
    expect(engine.activeSession).toMatchObject({ modelId: fixture.pack.id });
    const control = new AbortController();
    const pending = expect(engine.audit(fixture.pack.id, { ...input, jobDescription: "hang" }, control.signal))
      .rejects.toMatchObject({ code: "CANCELLED" });
    await new Promise<void>((resolve) => setImmediate(resolve));
    control.abort(new Error("caller context stays private"));
    await pending;
    expect(engine.activeSession).toBeNull();
    await expect(engine.audit(fixture.pack.id, input)).resolves.toMatchObject({ model: { id: fixture.pack.id } });
  } finally { await engine.dispose(); }
});
