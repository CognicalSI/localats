import { PackLoadError } from "@cognical/localats/browser";
import { cachedModel, loadModel, modelBytes, modelLoaded } from "./model-session.js";

/** Where the model is on this device. Downloading counts the model file's bytes; preparing covers the tokenizer,
 * verification and starting the runtime, which report no progress of their own. */
export type ModelPhase =
  | { readonly kind: "checking" }
  | { readonly kind: "missing" }
  | { readonly kind: "downloading"; readonly done: number; readonly total: number }
  | { readonly kind: "preparing" }
  | { readonly kind: "ready"; readonly saved: boolean }
  | { readonly kind: "failed"; readonly reason: ModelFailure };

/** Why the model could not be made ready: no connection, a download that broke off, or bytes that failed the pinned
 * SHA-256 check and were thrown away. */
export type ModelFailure = "offline" | "network" | "integrity";

type Listener = (phase: ModelPhase) => void;

/** Progress events arrive per network chunk; the page needs about ten a second. */
const progressInterval = 100;

function failureOf(error: unknown): ModelFailure {
  if (!navigator.onLine) return "offline";
  if (error instanceof PackLoadError && error.code === "MODEL_INTEGRITY_FAILED") return "integrity";
  const message = error instanceof Error ? error.message : String(error);
  return /SHA-256|size mismatch|declared size/i.test(message) ? "integrity" : "network";
}

const saveData = () =>
  (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData === true;

/**
 * Owns the page's one model download: its progress, cancellation and readiness. Audits wait for it and never
 * cancel it, so editing a document while the model downloads loses nothing; only the model controls cancel it.
 */
export class ModelLoader {
  private phase: ModelPhase = { kind: "checking" };
  private readonly listeners = new Set<Listener>();
  private download?: AbortController;
  private task?: Promise<void>;
  /** Set once the person has started a check, so the download begins (or resumes) without another click. */
  private wanted = false;
  private cached = false;

  constructor() {
    addEventListener("online", () => {
      if (this.wanted && this.phase.kind === "failed") void this.start().catch(() => undefined);
    });
  }

  get current() { return this.phase; }
  get bytes() { return modelBytes; }

  subscribe(listener: Listener) {
    this.listeners.add(listener);
    listener(this.phase);
    return () => { this.listeners.delete(listener); };
  }

  private set(phase: ModelPhase) {
    this.phase = phase;
    for (const listener of this.listeners) listener(phase);
  }

  /** Finds a saved pack that still matches its pinned SHA-256 and loads it straight away, since that needs no network.
   * This asks only whether the model is on this device; whether the whole app is ready offline is a separate question
   * (the agent tools' status), which also needs the offline service worker. */
  async init() {
    const saved = await cachedModel().catch(() => undefined);
    if (this.phase.kind !== "checking") return;
    this.cached = !!saved;
    if (this.cached || this.wanted) void this.start().catch(() => undefined);
    else this.set({ kind: "missing" });
  }

  /** The person has begun a check: fetch the model in the background, unless they asked the browser to save data. */
  prefetch() {
    if (this.wanted) return;
    if (saveData()) return;
    this.wanted = true;
    if (this.phase.kind === "missing") void this.start().catch(() => undefined);
  }

  /** Starts the download, or joins the one under way, and resolves once the model can audit. `save` downloads a
   * pack that is active but could not be saved, to try saving it again. */
  start(options: { save?: boolean } = {}): Promise<void> {
    this.wanted = true;
    if (this.task) return this.task;
    if (this.phase.kind === "ready" && modelLoaded() && !options.save) return Promise.resolve();
    const controller = new AbortController();
    this.download = controller;
    this.set(this.cached && !options.save ? { kind: "preparing" } : { kind: "downloading", done: 0, total: modelBytes });
    let reported = 0;
    const task = loadModel(controller.signal, (done, total) => {
      if (controller.signal.aborted || this.download !== controller) return;
      const now = performance.now();
      if (done < total && now - reported < progressInterval) return;
      reported = now;
      this.set(done < total ? { kind: "downloading", done, total } : { kind: "preparing" });
    }, { retryPersistence: options.save }).then(({ persisted }) => {
      this.cached ||= persisted;
      this.set({ kind: "ready", saved: persisted });
    }, (error: unknown) => {
      this.set(controller.signal.aborted ? { kind: "missing" } : { kind: "failed", reason: failureOf(error) });
      throw error;
    }).finally(() => {
      if (this.download === controller) {
        this.download = undefined;
        this.task = undefined;
      }
    });
    // Callers that only start the download don't wait for it; their failures show in the phase instead.
    task.catch(() => undefined);
    this.task = task;
    return task;
  }

  /** Stops a download in progress. A check waiting for the model stops with it. */
  cancel() {
    if (this.phase.kind !== "downloading") return;
    this.wanted = false;
    this.download?.abort(new DOMException("The model download was cancelled.", "AbortError"));
  }

  /** Resolves when the model can audit, starting it if needed. The signal stops the wait, not the download. */
  async whenReady(signal?: AbortSignal) {
    signal?.throwIfAborted();
    if (this.phase.kind === "ready" && modelLoaded()) return;
    const task = this.start();
    if (!signal) return task;
    let stop = () => {};
    const aborted = new Promise<never>((_, reject) => {
      stop = () => reject(signal.reason);
      signal.addEventListener("abort", stop, { once: true });
    });
    try {
      await Promise.race([task, aborted]);
    } finally {
      signal.removeEventListener("abort", stop);
    }
  }
}
