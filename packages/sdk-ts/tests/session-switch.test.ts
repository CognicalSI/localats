import { expect, it } from "vitest";
import { ByteLevelBpeTokenizer } from "../src/index.js";
import type { ReaderInput } from "../src/index.js";
import type { WorkerOptions } from "../src/runtime/onnx-worker.js";
import { WorkerSession } from "../src/runtime/worker-session.js";
import { MockReader } from "./helpers/reader.js";
import { DEFAULT_PACK_CATALOG } from "../src/catalog/default-catalog.js";

const tokenizer = new ByteLevelBpeTokenizer({ model: { type: "BPE", vocab: {} } });
const input = { resume: "Python services", jobDescription: "Required: Python", evaluationDate: "2026-12-18" };
const fixture = DEFAULT_PACK_CATALOG[0];
if (fixture.status !== "available") throw new Error("Expected an available pack");
const manifest = fixture.manifest;
function options(label: string): WorkerOptions {
  const id = `localats-v1-${label}`;
  return { runtime: "wasm", model: { manifest: { ...manifest, id, filename: `${id}.onnx` } } };
}
const A = options("a");
const B = options("b");

function harness() {
  const events: string[] = [];
  const gates = new Map<string, Promise<void>>();
  const auditGates = new Map<string, Promise<void>>();
  let active = 0;
  const marker = (id: string) => id.split("-").at(-1)!;
  const prepare = async (model: WorkerOptions["model"]) => ({
    wasm: undefined,
    pack: { manifest: model.manifest!, bytes: new Uint8Array(), tokenizerJson: {},
      tokenizerSha256: model.manifest!.tokenizerSha256!, persisted: true },
  });
  const session = new WorkerSession(prepare, (model) => {
    const selected = model.manifest!;
    const id = marker(selected.id);
    class Backend extends MockReader {
      override readonly maxTokens = 4096;
      persisted = true;
      private active = false;
      override async load() {
        events.push(`load:${id}`);
        await gates.get(id);
        this.active = true;
        expect(++active).toBe(1);
      }
      override async dispose() {
        if (this.active) {
          events.push(`dispose:${id}`);
          this.active = false;
          active--;
        }
      }
      override getInfo() {
        if (!this.active) throw new Error("Disposed");
        return { ...super.getInfo(), id: selected.id, version: selected.version, sha256: selected.sha256, runtime: "wasm" };
      }
      getSessionIdentity(executionProfileId: string) {
        const info = this.getInfo();
        return { modelId: info.id, modelVersion: info.version, modelSha256: info.sha256,
          tokenizerSha256: selected.tokenizerSha256!, runtime: info.runtime, executionProfileId };
      }
      override async score(request: ReaderInput) {
        this.getInfo();
        await auditGates.get(id);
        this.getInfo();
        events.push(`score:${id}`);
        return super.score(request);
      }
    }
    return new Backend(tokenizer);
  });
  return { session, events, gates, auditGates,
    load: (id: number, options: WorkerOptions, signal = new AbortController().signal) => session.load(id, options, signal) };
}

function deferred() {
  let resolve!: () => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<void>((accept, fail) => { resolve = accept; reject = fail; });
  return { promise, resolve, reject };
}

it("reuses A for the same verified identity", async () => {
  const { session, load, events } = harness();
  const first = await load(1, A);
  const second = await load(2, A);
  expect(second).toEqual(first);
  expect(events).toEqual(["load:a"]);
  await expect(session.audit(1, input)).rejects.toThrow("unavailable");
  expect((await session.audit(2, input, first.identity)).model.id).toBe(A.model.manifest!.id);
  await session.dispose();
});

it("disposes each old session on A to B to A", async () => {
  const { session, load, events } = harness();
  const first = await load(1, A);
  const second = await load(2, B);
  expect(second.identity.modelId).toBe(B.model.manifest!.id);
  await expect(session.audit(2, input, first.identity)).rejects.toThrow("unavailable");
  expect(await load(3, A)).toEqual(first);
  expect(events).toEqual(["load:a", "dispose:a", "load:b", "dispose:b", "load:a"]);
  await session.dispose();
});

it("serializes a B request received while A is loading", async () => {
  const { session, load, events, gates } = harness();
  const startingA = deferred();
  gates.set("a", startingA.promise);
  const first = load(1, A);
  const second = load(2, B);
  await Promise.resolve();
  expect(events).not.toContain("load:b");
  startingA.resolve();
  expect((await first).identity.modelId).toBe(A.model.manifest!.id);
  expect((await second).identity.modelId).toBe(B.model.manifest!.id);
  expect(events).toEqual(["load:a", "dispose:a", "load:b"]);
  await session.dispose();
});

it("finishes the queued A batch on A when B is requested", async () => {
  const { session, load, events, auditGates } = harness();
  const { identity } = await load(1, A);
  const scoring = deferred();
  auditGates.set("a", scoring.promise);
  const batch = Promise.all([session.audit(1, input, identity), session.audit(1, input, identity)]);
  const replacement = load(2, B);
  scoring.resolve();
  expect((await batch).map((r) => r.model.id)).toEqual([identity.modelId, identity.modelId]);
  await replacement;
  const disposal = events.indexOf("dispose:a");
  expect(disposal).toBeGreaterThan(1);
  expect(events.slice(disposal)).toEqual(["dispose:a", "load:b"]);
  await session.dispose();
});

it("rejects B audits after a failed B initialization and permits recovery", async () => {
  const { session, load, events, gates } = harness();
  await load(1, A);
  const failing = deferred();
  gates.set("b", failing.promise);
  const replacement = expect(load(2, B)).rejects.toThrow("init failed");
  const audit = expect(session.audit(2, input)).rejects.toThrow("unavailable");
  failing.reject(new Error("init failed"));
  await replacement;
  await audit;
  await load(3, A);
  expect(events).toEqual(["load:a", "dispose:a", "load:b", "load:a"]);
  await session.dispose();
});

it("disposes a cancelled replacement before serving another model", async () => {
  const { session, load, events, gates } = harness();
  await load(1, A);
  const initializing = deferred();
  gates.set("b", initializing.promise);
  const control = new AbortController();
  const replacement = expect(load(2, B, control.signal)).rejects.toMatchObject({ name: "AbortError" });
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  expect(events).toEqual(["load:a", "dispose:a", "load:b"]);
  control.abort();
  initializing.resolve();
  await replacement;
  await expect(session.audit(2, input)).rejects.toThrow("unavailable");
  await load(3, A);
  expect(events).toEqual(["load:a", "dispose:a", "load:b", "dispose:b", "load:a"]);
  await session.dispose();
});
