import type { ModelFailure, ModelLoader, ModelPhase } from "../engine/model-loader.js";
import { format, formatPercent, formatSize, text, type MessageKey } from "../i18n";

function get<T extends HTMLElement>(selector: string) {
  return document.querySelector<T>(selector)!;
}

/** How much of the model is on this device, from 0 to 1. */
export function progressOf(phase: ModelPhase) {
  if (phase.kind === "downloading") return phase.total ? phase.done / phase.total : 0;
  return phase.kind === "preparing" || phase.kind === "ready" ? 1 : 0;
}

/** "34% of 46.29 MB" while the model downloads; otherwise nothing. */
export function progressLine(phase: ModelPhase) {
  if (phase.kind !== "downloading") return "";
  return format("modelProgress", { percent: formatPercent(Math.floor(progressOf(phase) * 100)), total: formatSize(phase.total) });
}

const stepLabel: Record<ModelPhase["kind"], MessageKey> = {
  checking: "modelStepChecking", missing: "modelStepMissing", downloading: "modelStepDownloading",
  preparing: "modelStepPreparing", ready: "modelStepReady", failed: "modelStepFailed",
};
const runtimeLabel: Record<Exclude<ModelPhase["kind"], "ready">, MessageKey> = {
  checking: "runtimeChecking", missing: "runtimeMissing", downloading: "runtimeDownloading",
  preparing: "runtimePreparing", failed: "runtimeFailed",
};

const failureDetail: Record<ModelFailure, MessageKey> = {
  offline: "modelOffline", network: "modelConnection", integrity: "modelIntegrity",
};
/** The full reason, for the model panel and for a check the failure stopped. */
export const failureMessage: Record<ModelFailure, MessageKey> = {
  offline: "modelRunOffline", network: "modelRunFailed", integrity: "modelRunIntegrity",
};

function stepDetail(phase: ModelPhase, bytes: number) {
  switch (phase.kind) {
    case "missing": return formatSize(bytes);
    case "downloading": return progressLine(phase);
    case "ready": return text(phase.saved ? "modelSaved" : "modelSessionOnly");
    case "failed": return text(failureDetail[phase.reason]);
    default: return "";
  }
}

function packStatus(phase: ModelPhase): MessageKey | undefined {
  switch (phase.kind) {
    case "missing": return "packAvailable";
    case "downloading": return "modelStepDownloading";
    case "preparing": return "packPreparing";
    case "ready": return phase.saved ? "packSaved" : "packActive";
    case "failed": return failureMessage[phase.reason];
    default: return undefined;
  }
}

/**
 * Shows the model's phase wherever the page talks about the model: the report's checklist, the toolbar chip, the
 * status bar and the model panel. Live regions only change when the phase does, so a screen reader hears "Downloading
 * the model" once rather than every percent; the figures sit in the progress bar and the visible text beside it.
 */
export function bindModelStatus(models: ModelLoader) {
  const row = get("#check-model");
  const label = get("#model-step-label");
  const detail = get("#model-step-detail");
  const action = get<HTMLButtonElement>("#model-step-action");
  const meter = get("#model-meter");
  const chip = get("#model-button");
  const chipSize = get("#model-button .chip-size");
  const runtime = get("#runtime-status");
  const panel = get("#model-panel");
  const status = get("#pack-status");
  const panelDetail = get("#pack-detail");
  const panelButton = get<HTMLButtonElement>("#download-model");
  const shortSize = chipSize.textContent ?? "";
  let shownKind = "";

  function act() {
    const phase = models.current;
    if (phase.kind === "downloading") models.cancel();
    else if (phase.kind === "ready" && !phase.saved) void models.start({ save: true }).catch(() => undefined);
    else if (phase.kind === "missing" || phase.kind === "failed") void models.start().catch(() => undefined);
  }
  action.addEventListener("click", act);
  panelButton.addEventListener("click", act);

  models.subscribe((phase) => {
    const progress = progressOf(phase);
    for (const element of [row, chip, panel]) {
      element.dataset.state = phase.kind;
      element.style.setProperty("--progress", String(progress));
    }
    meter.setAttribute("aria-valuenow", String(Math.floor(progress * 100)));
    detail.textContent = stepDetail(phase, models.bytes);
    panelDetail.textContent = progressLine(phase);
    chipSize.textContent = phase.kind === "downloading" ? formatPercent(Math.floor(progress * 100)) : shortSize;

    if (phase.kind === shownKind) return;
    shownKind = phase.kind;
    label.textContent = text(stepLabel[phase.kind]);
    const verb: MessageKey | undefined = phase.kind === "missing" ? "modelDownload"
      : phase.kind === "downloading" ? "modelCancel"
      : phase.kind === "failed" ? "modelRetry" : undefined;
    action.hidden = !verb;
    if (verb) action.textContent = text(verb);
    // The panel's button keeps the name agents are told to look for: "Open Model and select Download pack."
    const panelVerb: MessageKey | undefined = phase.kind === "ready" ? (phase.saved ? undefined : "saveOffline")
      : phase.kind === "missing" ? "downloadPack" : verb;
    panelButton.hidden = !panelVerb;
    if (panelVerb) panelButton.textContent = text(panelVerb);
    const message = packStatus(phase);
    status.textContent = message ? text(message) : "";
    if (phase.kind !== "ready") {
      runtime.textContent = text(runtimeLabel[phase.kind]);
      delete runtime.dataset.runtime;
    } else if (!runtime.dataset.runtime) runtime.textContent = "ONNX · WASM";
  });
}
