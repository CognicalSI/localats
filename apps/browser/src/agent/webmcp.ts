import { auditInput, emptyInput, handleInput, type AuditController } from "../engine/audit-controller.js";
import { sampleJob, sampleResume } from "../sample.js";

type Tool = {
  name: string;
  description: string;
  inputSchema: object;
  annotations: { readOnlyHint: boolean; untrustedContentHint: boolean };
  execute(input?: unknown, context?: { signal?: AbortSignal }): unknown;
};
type ModelContext = {
  registerTool(tool: Tool, options: { signal: AbortSignal }): void | Promise<void>;
  unregisterTool?(name: string): void | Promise<void>;
};
type ContextOwner = { modelContext?: ModelContext };

export type AgentSubmitEvent = SubmitEvent & {
  agentInvoked?: boolean;
  respondWith?(result: Promise<unknown>): void;
};

function getContext(owner: ContextOwner): ModelContext | undefined {
  try {
    const context = owner.modelContext;
    if (typeof context?.registerTool === "function") return context;
  } catch { /* This owner may expose an incomplete experimental interface. */ }
}

export function topLevelSecure(win: Window) {
  return win.isSecureContext && win.top === win;
}

function fail(code: "PARSE_FAILED" | "ACCESS_DENIED") {
  return { schemaVersion: "localats.tool.error.v1", code, retryable: false,
    message: code === "PARSE_FAILED" ? "Provide valid tool input." : "This tool is unavailable." };
}

function noArguments(input: unknown) {
  return input === undefined || !!input && typeof input === "object" && !Array.isArray(input) && !Object.keys(input).length;
}

export class WebMcpBridge {
  private registration?: AbortController;
  private transition = Promise.resolve();
  private attached = false;

  constructor(private readonly win: Window, private readonly controller: AuditController,
    private readonly status: () => Promise<unknown>) {}

  private tools(signal: AbortSignal): Tool[] {
    const define = (name: string, description: string, inputSchema: object, readOnlyHint: boolean,
      execute: Tool["execute"]): Tool => ({
      name, description, inputSchema, annotations: { readOnlyHint, untrustedContentHint: false },
      execute: (input, context) => signal.aborted ? fail("ACCESS_DENIED") : execute(input, context),
    });
    return [
      define("audit_resume", "Audit a résumé against a job description using the cached local model. Returns coverage only.",
        auditInput, false, (input, context) => this.controller.runAgent(input, context?.signal)),
      define("get_current_report", "Get the coverage summary for the active agent audit handle.",
        handleInput, true, (input) => this.controller.getCurrentReport(input)),
      define("get_model_status", "Check whether the local neural audit is ready.",
        emptyInput, true, (input) => noArguments(input) ? this.status() : fail("PARSE_FAILED")),
      define("load_sample_audit", "Run the built-in sample with the cached local model.",
        emptyInput, false, (input, context) => noArguments(input) ? this.controller.runAgent({
          resume_text: sampleResume, job_description: sampleJob,
        }, context?.signal) : fail("PARSE_FAILED")),
    ];
  }

  private readonly resume = () => { void this.start(); };

  private readonly pause = () => {
    this.registration?.abort();
    this.registration = undefined;
    this.controller.invalidate();
  };

  attach() {
    if (this.attached || !topLevelSecure(this.win)) return;
    this.attached = true;
    this.win.addEventListener("pagehide", this.pause);
    this.win.addEventListener("pageshow", this.resume);
    this.resume();
  }

  start() {
    if (!topLevelSecure(this.win) || this.registration) return this.transition;
    const context = getContext(this.win.document as ContextOwner) ?? getContext(this.win.navigator as ContextOwner);
    if (!context) return this.transition;
    const registration = new AbortController();
    this.registration = registration;
    const { signal } = registration;
    const installed: string[] = [];
    const cleanup = async () => {
      for (const name of installed.splice(0).reverse()) {
        try { await context.unregisterTool?.(name); }
        catch { /* Native registrations use AbortSignal, legacy removal is best effort. */ }
      }
    };
    this.transition = this.transition.then(async () => {
      try {
        for (const tool of this.tools(signal)) {
          signal.throwIfAborted();
          await context.registerTool(tool, { signal });
          installed.push(tool.name);
        }
        signal.throwIfAborted();
        signal.addEventListener("abort", () => { this.transition = this.transition.then(cleanup); }, { once: true });
      } catch {
        registration.abort();
        await cleanup();
        if (this.registration === registration) this.registration = undefined;
      }
    });
    return this.transition;
  }
}
