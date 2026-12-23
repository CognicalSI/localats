import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Progress } from "@cognical/localats";

type Load = { signal: AbortSignal; progress?: Progress; resolve: (value: { persisted: boolean }) => void; reject: (error: unknown) => void };
const session = vi.hoisted(() => ({
  loads: [] as Load[],
  loaded: false,
  cached: false,
}));

vi.mock("../src/engine/model-session.js", () => ({
  modelBytes: 1_000,
  modelLoaded: () => session.loaded,
  cachedModel: async () => session.cached ? { id: "localats-v1-32m-tech-en", bytes: 1_000 } : undefined,
  loadModel: (signal: AbortSignal, progress?: Progress) => new Promise<{ persisted: boolean }>((resolve, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    session.loads.push({
      signal, progress, reject,
      resolve: (value) => { session.loaded = true; resolve(value); },
    });
  }),
}));

const { ModelLoader } = await import("../src/engine/model-loader.js");

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
let online: Array<() => void> = [];

beforeEach(() => {
  session.loads = [];
  session.loaded = false;
  session.cached = false;
  online = [];
  vi.stubGlobal("navigator", { onLine: true });
  vi.stubGlobal("addEventListener", (type: string, listener: () => void) => { if (type === "online") online.push(listener); });
});
afterEach(() => vi.unstubAllGlobals());

async function freshLoader() {
  const loader = new ModelLoader();
  const phases: string[] = [];
  loader.subscribe((phase) => phases.push(phase.kind));
  await loader.init();
  return { loader, phases };
}

describe("ModelLoader", () => {
  it("waits for the person to start a check before downloading, then reports progress until the model is ready", async () => {
    const { loader, phases } = await freshLoader();
    expect(loader.current).toEqual({ kind: "missing" });
    expect(session.loads).toHaveLength(0);

    loader.prefetch();
    expect(session.loads).toHaveLength(1);
    session.loads[0]!.progress?.(1_000, 1_000);
    expect(loader.current).toEqual({ kind: "preparing" });
    session.loads[0]!.resolve({ persisted: true });
    await settle();
    expect(loader.current).toEqual({ kind: "ready", saved: true });
    expect(phases).toEqual(["checking", "missing", "downloading", "preparing", "ready"]);
  });

  it("loads a saved pack at once, without waiting for a check", async () => {
    session.cached = true;
    const { loader } = await freshLoader();
    expect(session.loads).toHaveLength(1);
    expect(loader.current).toEqual({ kind: "preparing" });
  });

  it("does not fetch the model in the background when the browser asks to save data", async () => {
    vi.stubGlobal("navigator", { onLine: true, connection: { saveData: true } });
    const { loader } = await freshLoader();
    loader.prefetch();
    expect(session.loads).toHaveLength(0);
    void loader.start();
    expect(session.loads).toHaveLength(1);
  });

  it("lets a check stop waiting without cancelling the download, so editing a document loses nothing", async () => {
    const { loader } = await freshLoader();
    const check = new AbortController();
    const waiting = loader.whenReady(check.signal);
    check.abort(new DOMException("Edited", "AbortError"));
    await expect(waiting).rejects.toThrow("Edited");
    expect(session.loads[0]!.signal.aborted).toBe(false);

    const next = loader.whenReady(new AbortController().signal);
    expect(session.loads).toHaveLength(1);
    session.loads[0]!.resolve({ persisted: true });
    await expect(next).resolves.toBeUndefined();
  });

  it("cancels the download from the model controls, and the waiting check stops with it", async () => {
    const { loader } = await freshLoader();
    const waiting = loader.whenReady();
    session.loads[0]!.progress?.(400, 1_000);
    loader.cancel();
    await expect(waiting).rejects.toThrow("cancelled");
    expect(loader.current).toEqual({ kind: "missing" });
  });

  it("names why the model could not be made ready", async () => {
    const { loader } = await freshLoader();
    const network = loader.start();
    session.loads[0]!.reject(new TypeError("Failed to fetch"));
    await expect(network).rejects.toThrow();
    expect(loader.current).toEqual({ kind: "failed", reason: "network" });

    const integrity = loader.start();
    session.loads[1]!.reject(new Error("Model SHA-256 or size mismatch"));
    await expect(integrity).rejects.toThrow();
    expect(loader.current).toEqual({ kind: "failed", reason: "integrity" });

    vi.stubGlobal("navigator", { onLine: false });
    const offline = loader.start();
    session.loads[2]!.reject(new TypeError("Failed to fetch"));
    await expect(offline).rejects.toThrow();
    expect(loader.current).toEqual({ kind: "failed", reason: "offline" });
  });

  it("retries a wanted download when the connection comes back", async () => {
    vi.stubGlobal("navigator", { onLine: false });
    const { loader } = await freshLoader();
    loader.prefetch();
    session.loads[0]!.reject(new TypeError("Failed to fetch"));
    await settle();
    expect(loader.current).toEqual({ kind: "failed", reason: "offline" });

    vi.stubGlobal("navigator", { onLine: true });
    for (const listener of online) listener();
    expect(session.loads).toHaveLength(2);
    expect(loader.current.kind).toBe("downloading");
  });
});
