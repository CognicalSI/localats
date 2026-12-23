import Ajv from "ajv/dist/2020.js";
import { expect, it, vi } from "vitest";
import { PackLoadError } from "@cognical/localats/browser";
import type { AuditReportV1 } from "@cognical/localats";
import { AuditController } from "../src/engine/audit-controller.js";
import { WebMcpBridge } from "../src/agent/webmcp.js";
import { modelSessionState } from "../src/engine/model-session.js";
import { sampleJob, sampleResume } from "../src/sample.js";
import { schemas } from "./fixtures/webmcp-schemas.json";

const ajv = new Ajv({ strict: false, validateFormats: false });
for (const [name, schema] of Object.entries(schemas)) {
  ajv.addSchema(schema, `urn:localats:spec:${name}`);
}

const input = { resume_text: sampleResume, job_description: sampleJob };
const canonical = {
  model: { id: "localats-v1-32m-tech-en", version: "1.1.0", runtime: "wasm", backend: "onnx" },
  evaluationDate: "2026-12-21",
  documentDiagnostics: { coverageComplete: true },
  score: { matchScore: 100, verdict: "Strong Match", requiredSupported: 1, requiredTotal: 1,
    preferredSupported: 0, preferredTotal: 0, mandatoryGaps: [] },
  findings: [{ text: "private employer and contact details" }],
} as unknown as AuditReportV1;

const ports = () => ({
  hasHumanWork: vi.fn(() => false), onState: vi.fn(), onReport: vi.fn(),
  evaluateAgent: vi.fn(async () => canonical), evaluateHuman: vi.fn(async () => canonical),
});
function validate(value: {schemaVersion: string}) {
  const name = value.schemaVersion.replace("localats.tool.", "tool-").replace(".v1", "-v1");
  const check = ajv.getSchema(`urn:localats:spec:${name}`)!;
  expect(check(value), JSON.stringify(check.errors)).toBe(true);
}

it("projects exact summary output and shares only the active agent audit", async () => {
  const callbacks = ports();
  const controller = new AuditController(callbacks);
  const first = await controller.runAgent(input);
  validate(first);
  expect(first).toMatchObject({ kind: "summary", privacyApplied: true, score: { coverageComplete: true },
    engine: { runtime: "browser-wasm", executionProfileId: "localats-v1-4096-strict" } });
  expect(JSON.stringify(first)).not.toContain("private employer");
  expect(callbacks.onState.mock.calls).toEqual([["running"], ["complete"]]);
  const handle = "auditHandle" in first ? first.auditHandle : "";
  expect(controller.getCurrentReport({ audit_handle: handle })).toEqual(first);
  const replacement = await controller.runAgent(input);
  expect(replacement).toHaveProperty("auditHandle");
  expect(controller.getCurrentReport({ audit_handle: handle })).toMatchObject({ code: "ACCESS_DENIED" });
  controller.retireAgentReport();
  expect(controller.getCurrentReport({ audit_handle: "auditHandle" in replacement ? replacement.auditHandle : "" }))
    .toMatchObject({ code: "ACCESS_DENIED" });
  await controller.runHuman({ resume: sampleResume, jobDescription: sampleJob, evaluationDate: "2026-12-21" });
  expect(controller.getCurrentReport({ audit_handle: handle })).toMatchObject({ code: "ACCESS_DENIED" });
});

it("keeps human drafts and running human audits private", async () => {
  const callbacks = ports();
  const controller = new AuditController(callbacks);
  callbacks.hasHumanWork.mockReturnValueOnce(true);
  const conflict = await controller.runAgent(input);
  validate(conflict);
  expect(conflict).toMatchObject({ code: "CONFLICT_HUMAN_WORK" });
  const human = controller.runHuman({ resume: sampleResume, jobDescription: sampleJob, evaluationDate: "2026-12-21" });
  expect(await controller.runAgent(input)).toMatchObject({ code: "CONFLICT_HUMAN_WORK" });
  await human;
  expect(callbacks.evaluateAgent).not.toHaveBeenCalled();
});

it("cancels a retired audit and does not expose its result", async () => {
  const callbacks = ports();
  const controller = new AuditController(callbacks);
  let complete!: (value: AuditReportV1) => void;
  callbacks.evaluateAgent.mockImplementation(() => new Promise((resolve) => { complete = resolve; }));
  const pending = controller.runAgent(input);
  await vi.waitFor(() => expect(callbacks.evaluateAgent).toHaveBeenCalled());
  controller.invalidate();
  complete(canonical);
  expect(await pending).toMatchObject({ code: "CANCELLED" });
  expect(callbacks.onReport).not.toHaveBeenCalled();
});

it("returns sanitized model-readiness and integrity errors", async () => {
  const callbacks = ports();
  const controller = new AuditController(callbacks);
  callbacks.evaluateAgent.mockRejectedValueOnce(new PackLoadError("MODEL_NOT_READY", "private file name"));
  const missing = await controller.runAgent(input);
  validate(missing);
  expect(missing).toMatchObject({ code: "MODEL_NOT_READY", downloadBytes: 49_875_350, retryable: true });
  expect(JSON.stringify(missing)).not.toContain("private file name");
  callbacks.evaluateAgent.mockRejectedValueOnce(new PackLoadError("MODEL_INTEGRITY_FAILED", "secret"));
  const corrupt = await controller.runAgent(input);
  validate(corrupt);
  expect(corrupt).toMatchObject({ code: "MODEL_INTEGRITY_FAILED", retryable: false });
});

it.each([
  [{ segment: "legal" }, "UNSUPPORTED_SEGMENT"],
  [{ language: "de" }, "UNSUPPORTED_LANGUAGE"],
  [{ evaluation_date: "2025-02-29" }, "PARSE_FAILED"],
  [{ include_quotes: true }, "PARSE_FAILED"],
])("rejects invalid or incompatible selectors %j before loading", async (override, code) => {
  const callbacks = ports();
  const output = await new AuditController(callbacks).runAgent({ ...input, ...override });
  validate(output);
  expect(output).toMatchObject({ code });
  expect(callbacks.evaluateAgent).not.toHaveBeenCalled();
});

function mockWindow(doc: object, nav = {}) {
  const win = Object.assign(new EventTarget(), { document: doc, navigator: nav, isSecureContext: true });
  return Object.assign(win, { top: win }) as unknown as Window;
}

it("uses the navigator fallback for a throwing document getter and restores registrations after pagehide", async () => {
  const doc = { get modelContext() { throw new Error("unavailable"); } };
  const names = new Set<string>();
  const registerTool = vi.fn(({ name }: {name: string}) => { names.add(name); });
  const unregisterTool = vi.fn(async (name: string) => { names.delete(name); });
  const win = mockWindow(doc, { modelContext: { registerTool, unregisterTool } });
  const controller = new AuditController(ports());
  const bridge = new WebMcpBridge(win, controller, async () => ({}));
  bridge.attach();
  bridge.attach();
  await bridge.start();
  expect(names.size).toBe(4);
  expect(registerTool).toHaveBeenCalledTimes(4);
  win.dispatchEvent(new Event("pagehide"));
  win.dispatchEvent(new Event("pageshow"));
  await bridge.start();
  expect(unregisterTool).toHaveBeenCalledTimes(4);
  expect(registerTool).toHaveBeenCalledTimes(8);
  expect(names.size).toBe(4);
});

it("rolls back all owned registrations when async registration fails", async () => {
  const names = new Set<string>();
  const registerTool = vi.fn(async ({ name }: {name: string}, { signal }: {signal: AbortSignal}) => {
    if (name === "get_model_status") throw new Error("unsupported");
    names.add(name);
    signal.addEventListener("abort", () => names.delete(name));
  });
  const bridge = new WebMcpBridge(mockWindow({modelContext: {registerTool}}), new AuditController(ports()), async () => ({}));
  await bridge.start();
  expect(registerTool).toHaveBeenCalledTimes(3);
  expect(names.size).toBe(0);
});

it("denies WebMCP registration outside a secure top-level context", async () => {
  const registerTool = vi.fn();
  const win = mockWindow({ modelContext: { registerTool } });
  Object.defineProperty(win, "top", { value: {} });
  const bridge = new WebMcpBridge(win, new AuditController(ports()), async () => ({}));
  await bridge.start();
  expect(registerTool).not.toHaveBeenCalled();
});

it("projects model status under the frozen schema and requires controlling service worker", async () => {
  vi.stubGlobal("location", { href: "http://localhost/" });
  vi.stubGlobal("navigator", {});
  try {
    const status = await modelSessionState();
    validate(status);
    expect(status).toMatchObject({
      loaded: false, loading: false, verifiedCached: false, durable: false,
      neuralReady: false, offlineReady: false, cacheLocationKind: "default", lastAuditEngine: null,
      installedModels: [{ integrity: "missing" }], activeSession: null,
    });
  } finally { vi.unstubAllGlobals(); }
});
