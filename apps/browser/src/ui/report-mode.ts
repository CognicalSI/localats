import type { AuditResult } from "../engine/inference-adapter";

export type AuditEngine = AuditResult["engine"];

export const auditModeNotice = (engine: AuditEngine) =>
  engine === "preview"
    ? { dataEngine: "preview" as const, titleKey: "auditModePreviewTitle" as const, bodyKey: "auditModePreviewBody" as const }
    : undefined;

export const runtimeLabel = (engine: AuditEngine) =>
  engine === "preview" ? "Rule-based preview" : engine === "webgpu" ? "ONNX WebGPU" : "ONNX WASM";

/** A blank feedback template that carries only the runtime name, never résumé or job text. */
export const feedbackHref = (engine: AuditEngine) => {
  const body = `What went well or what should we fix?\n\nPlease do not include résumé or job description text.\n\nRuntime: ${runtimeLabel(engine)}`;
  return `mailto:hello@cognically.com?subject=${encodeURIComponent("LocalATS feedback")}&body=${encodeURIComponent(body)}`;
};
