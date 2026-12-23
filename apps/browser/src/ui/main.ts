import { normalizeText } from "@cognical/localats/browser";
import type { PreparedDocument } from "@cognical/localats";
import { auditWindowTokens, evaluate, evaluateCached, forgetSavedModel, modelSessionState } from "../engine/model-session.js";
import { ModelLoader } from "../engine/model-loader.js";
import { AuditController } from "../engine/audit-controller.js";
import { presentAudit, type AuditResult } from "../engine/inference-adapter.js";
import { topLevelSecure, WebMcpBridge, type AgentSubmitEvent } from "../agent/webmcp.js";
import "./theme-toggle";
import { readResume } from "../pdf/document";
import { formatNumber, initLocale, text, type MessageKey } from "../i18n";
import { createStepper } from "./mobile-stepper";
import { startRuntimeStatus } from "./runtime-status";
import { setupModelPanel } from "./model-panel";
import { bindModelStatus, failureMessage, progressLine, progressOf } from "./model-status";
import { anchor } from "./anchor";
import { setupInfoSheet } from "./info-sheet";
import { setupBenchmarks } from "./benchmarks";
import { setupFooterMenu } from "./footer-menu";
import { bindShortcuts, renderShortcutHints, renderShortcutPage } from "./shortcuts";
import { setupTooltips } from "./tooltip";
import { sampleJob, sampleResume } from "../sample";
import { setupLayout } from "./editor-layout";
import { createReport } from "./report";

function get<T extends HTMLElement>(selector: string) {
  return document.querySelector<T>(selector)!;
}

await initLocale();
if (location.hostname === "localhost" || location.hostname === "127.0.0.1") {
  for (const link of document.querySelectorAll<HTMLAnchorElement>("[data-site-link]")) {
    const url = new URL(link.href);
    link.href = `http://localhost:4321${url.pathname}${url.hash}`;
  }
}
for (const year of document.querySelectorAll("#copyright-year, [data-year]")) year.textContent = String(new Date().getFullYear());
get<HTMLTextAreaElement>("#resume-text").placeholder = text("resumePlaceholder");
get<HTMLTextAreaElement>("#job-text").placeholder = text("jobPlaceholder");
const resume = get<HTMLTextAreaElement>("#resume-text");
const textarea = get<HTMLTextAreaElement>("#job-text");
const upload = get<HTMLInputElement>("#file");
const dropzone = get("#resume-input");
const layout = setupLayout();
const fileStatus = get("#file-status");
const auditStatus = get("#run-status");
const run = get<HTMLButtonElement>("#run");
const form = get<HTMLFormElement>("#audit-form");
const reportElement = get("#report");
reportElement.dataset.testid = "audit-report";
const declarative = topLevelSecure(window) && typeof SubmitEvent !== "undefined" && "respondWith" in SubmitEvent.prototype;
const next = get<HTMLButtonElement>("#next-job");
const report = createReport();
/** The one model download. A check waits for it, so every report comes from the model, never from rules. */
const models = new ModelLoader();
const stepper = createStepper();
let hasReport = false;
let humanEditors = false;
let fileRequest = 0;
let reading = false;
let busy = false;
let activeFile: AbortController | undefined;
let prepared: PreparedDocument | undefined;

function buttons() {
  const hasResume = !!resume.value.trim();
  const hasJob = !!textarea.value.trim();
  get("#sample-resume").hidden = !!resume.value || reading;
  get("#sample-job").hidden = !!textarea.value;
  get("#clear-job").hidden = !textarea.value;
  get("#clear-resume").hidden = !resume.value;
  get("#open-file").hidden = !resume.value;
  get("#try-example").hidden = reading || !!resume.value || !!textarea.value;
  next.disabled = reading || !hasResume;
  run.disabled = busy || reading;
  run.toggleAttribute("data-busy", busy);
  if (declarative) {
    if (reading || humanEditors) form.removeAttribute("toolname");
    else if (!form.hasAttribute("toolname")) form.setAttribute("toolname", "audit_resume_form");
  }
  const hint: MessageKey = busy ? (models.current.kind === "ready" ? "running" : "waitingHint")
    : !next.disabled && hasJob ? "readyHint" : "reportHint";
  get("#hint").textContent = text(hint);
  const progress = [["resume", hasResume && !reading], ["job", hasJob], ["run", hasReport]] as const;
  const firstOpen = progress.find(([, done]) => !done)?.[0];
  for (const [step, done] of progress) {
    const item = get(`#check-${step}`);
    item.toggleAttribute("data-done", done);
    item.toggleAttribute("data-current", step === firstOpen);
  }
  get("#resume-input").toggleAttribute("data-done", hasResume && !reading);
  get("#job-input").toggleAttribute("data-done", hasJob);
  get("#report").toggleAttribute("data-done", hasReport);
  stepper.allow(hasReport ? 3 : next.disabled ? 1 : 2);
}

const controller = new AuditController({
  hasHumanWork: () => reading || humanEditors,
  async evaluateHuman(input) {
    await models.whenReady(input.signal);
    return evaluate(input);
  },
  evaluateAgent: evaluateCached,
  onState(state) {
    busy = state === "running";
    reportElement.dataset.auditState = state === "complete" ? "done" : state;
    reportElement.setAttribute("aria-busy", String(busy));
    if (state !== "complete") {
      hasReport = false;
      report.clear();
      auditStatus.textContent = busy ? "" : state === "error" ? text("auditFailed") : "";
    }
    showRunProgress();
    buttons();
  },
  onReport(canonical, input, origin) {
    if (origin === "agent") {
      resume.value = input.resume as string;
      textarea.value = input.jobDescription;
      humanEditors = false;
      updateMeter();
    }
    showAudit(presentAudit(canonical));
  },
});

/** While a check runs, says whether it is waiting for the model (with the download's progress) or checking. */
function showRunProgress() {
  const phase = models.current;
  const waiting = busy && phase.kind !== "ready";
  auditStatus.toggleAttribute("data-waiting", waiting);
  auditStatus.dataset.state = phase.kind;
  auditStatus.style.setProperty("--progress", String(progressOf(phase)));
  if (!busy) return;
  const message = text(waiting ? "modelWaiting" : "running");
  let line = auditStatus.querySelector<HTMLElement>(".run-message");
  if (line?.textContent !== message) {
    line = document.createElement("span");
    line.className = "run-message";
    line.textContent = message;
    auditStatus.replaceChildren(line);
  }
  if (!waiting) return;
  let meter = auditStatus.querySelector<HTMLElement>(".run-progress");
  if (!meter) {
    meter = document.createElement("span");
    meter.className = "run-progress";
    meter.setAttribute("aria-hidden", "true");
    meter.innerHTML = '<span class="load-meter"><i></i></span><small></small>';
    auditStatus.append(meter);
  }
  meter.querySelector("small")!.textContent = progressLine(phase) || text(phase.kind === "preparing" ? "modelStepPreparing" : "modelStepChecking");
}

function updateMeter() {
  for (const [id, input] of [["resume", resume], ["job", textarea]] as const) {
    const count = input.value.trim() ? input.value.trim().split(/\s+/).length : 0;
    get(`#${id}-count`).textContent = `${formatNumber(count)} ${text(count === 1 ? "word" : "words")}`;
  }
  const approximate = textarea.value.match(/[\p{L}\p{N}]+|[^\s\p{L}\p{N}]/gu)?.length ?? 0;
  const over = approximate > auditWindowTokens;
  get("#window-meter").textContent = `${formatNumber(approximate)} / ${formatNumber(auditWindowTokens)} ${text("tokenEstimate")}${over ? ` · ${text("jobTooLong")}` : ""}`;
  get("#window-meter").toggleAttribute("data-over", over);
  const fill = document.querySelector<HTMLElement>("#token-fill");
  if (fill) fill.style.inlineSize = `${Math.min(approximate / auditWindowTokens, 1) * 100}%`;
}

function updateInputs() {
  humanEditors = !!(resume.value || textarea.value);
  // Starting a check is the cue to fetch the model, so it is usually ready by the time both documents are in.
  if (humanEditors) models.prefetch();
  controller.invalidate();
  updateMeter();
}

async function read(file: File) {
  const request = ++fileRequest;
  activeFile?.abort();
  const fileController = new AbortController();
  activeFile = fileController;
  reading = true;
  models.prefetch();
  controller.invalidate();
  upload.value = "";
  fileStatus.textContent = text("reading");
  fileStatus.classList.remove("error");
  buttons();
  try {
    const extracted = await readResume(file, fileController.signal);
    if (request !== fileRequest) return;
    prepared = extracted;
    resume.value = extracted.text;
    fileStatus.textContent = `${text("fileReady")} ${file.name}`;
    updateInputs();
  } catch (error) {
    if (request !== fileRequest) return;
    fileStatus.classList.add("error");
    fileStatus.textContent = error instanceof Error ? error.message : text("fileFailed");
  } finally {
    if (request === fileRequest) {
      activeFile = undefined;
      reading = false;
      buttons();
      updateMeter();
    }
  }
}

function clearFile() {
  fileRequest++;
  activeFile?.abort();
  activeFile = undefined;
  prepared = undefined;
  reading = false;
  fileStatus.classList.remove("error");
  fileStatus.textContent = "";
}
upload.addEventListener("change", () => { if (upload.files?.[0]) void read(upload.files[0]); });
dropzone.addEventListener("dragover", (event) => {
  if (!event.dataTransfer?.types.includes("Files")) return;
  event.preventDefault();
  dropzone.dataset.drag = "";
});
dropzone.addEventListener("dragleave", () => { delete dropzone.dataset.drag; });
dropzone.addEventListener("drop", (event) => {
  if (!event.dataTransfer?.files.length) return;
  event.preventDefault();
  delete dropzone.dataset.drag;
  if (event.dataTransfer?.files[0]) void read(event.dataTransfer.files[0]);
});
window.addEventListener("dragover", (event) => {
  if (event.dataTransfer?.types.includes("Files")) event.preventDefault();
});
window.addEventListener("drop", (event) => {
  if (event.dataTransfer?.files.length) event.preventDefault();
});
get("#sample-resume").addEventListener("click", () => {
  clearFile();
  resume.value = sampleResume;
  updateInputs();
});
get("#clear-resume").addEventListener("click", () => {
  clearFile();
  resume.value = "";
  updateInputs();
  resume.focus();
});
get("#clear-job").addEventListener("click", () => { textarea.value = ""; updateInputs(); textarea.focus(); });
get("#try-example").addEventListener("click", () => {
  clearFile();
  resume.value = sampleResume;
  textarea.value = sampleJob;
  updateInputs();
  run.click();
});
get("#sample-job").addEventListener("click", () => { textarea.value = sampleJob; updateInputs(); });
function editorInput(event: Event) {
  if (event.target === resume) clearFile();
  if (declarative && event.isTrusted && !(event instanceof InputEvent) && form.hasAttribute("toolname")
      && CSS.supports("selector(:tool-form-active)")) {
    // Native form prefill sends plain input events before marking the tool
    // active. Wait for that marker; typed and pasted text is protected at once.
    setTimeout(() => {
      if (form.matches(":tool-form-active")) {
        controller.retireAgentReport();
        updateMeter();
        buttons();
      } else updateInputs();
    }, 0);
  } else updateInputs();
}
resume.addEventListener("input", editorInput);
textarea.addEventListener("input", editorInput);
next.addEventListener("click", () => stepper.go(2));

function showAudit(result: AuditResult) {
  if (!result.findings.length) {
    auditStatus.textContent = text("noRequirements");
    return;
  }
  hasReport = true;
  auditStatus.textContent = "";
  stepper.allow(3);
  stepper.go(3);
  const diagnostics = result.diagnostics;
  const actualTokens = diagnostics?.jdTrimmedFromTokens ?? diagnostics?.jdTokens ?? 0;
  if (actualTokens > 0) {
    const over = actualTokens > auditWindowTokens;
    get("#window-meter").textContent = `${formatNumber(actualTokens)} / ${formatNumber(auditWindowTokens)} ${text("tokenEstimate")}${over ? ` · ${text("jobTooLong")}` : ""}`;
    get("#window-meter").toggleAttribute("data-over", over);
    const fill = document.querySelector<HTMLElement>("#token-fill");
    if (fill) fill.style.inlineSize = `${Math.min(actualTokens / auditWindowTokens, 1) * 100}%`;
  }
  const badge = get("#runtime-status");
  badge.dataset.runtime = result.engine;
  badge.textContent = result.engine === "preview" ? text("preview")
    : result.engine === "webgpu" ? "ONNX · WebGPU" : "ONNX · WASM";
  for (const fact of document.querySelectorAll('[data-model="runtime"]')) fact.textContent = badge.textContent;
  report.render(result, normalizeText(resume.value));
}

async function runHuman() {
  if (run.disabled) return;
  layout.restore();
  if (next.disabled || !textarea.value.trim()) {
    stepper.go(next.disabled ? 1 : 2);
    (next.disabled ? resume : textarea).focus();
    auditStatus.textContent = text("inputRequired");
    return;
  }
  humanEditors = true;
  const date = new Date();
  const evaluationDate = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  const source = prepared?.text === resume.value ? prepared : resume.value;
  try {
    await controller.runHuman({ resume: source, jobDescription: textarea.value, evaluationDate });
  } catch {
    // The controller has cleared the report; say why when the model is what stopped the check.
    const phase = models.current;
    if (phase.kind === "failed") auditStatus.textContent = text(failureMessage[phase.reason]);
    else if (phase.kind === "missing") auditStatus.textContent = text("modelRunCancelled");
  }
}

form.addEventListener("submit", (event: AgentSubmitEvent) => {
  event.preventDefault();
  if (event.agentInvoked) {
    if (declarative && event.respondWith) {
      event.respondWith(controller.runAgent({ resume_text: resume.value, job_description: textarea.value }));
    }
    return;
  }
  void runHuman();
});
form.addEventListener("reset", () => controller.invalidate());
if (declarative) {
  form.setAttribute("tooldescription", "Audit a résumé against a job description with the cached local model.");
  resume.setAttribute("toolparamdescription", "Résumé text");
  textarea.setAttribute("toolparamdescription", "Job description text");
}
window.addEventListener("hashchange", () => controller.retireAgentReport());
new WebMcpBridge(window, controller, modelSessionState).attach();

// Planned workspaces and the reset confirmation open beside the control that asked for them.
const mode = get<HTMLSelectElement>("#mode");
get<HTMLOptGroupElement>("#mode optgroup").label = text("planned");
const openRoadmap = anchor(get("#mode-panel"), get(".modes"), "start");
mode.addEventListener("change", () => {
  if (mode.value === "resume") return;
  const batch = mode.value === "batch";
  get("#mode-title").textContent = text(batch ? "batch" : "triage");
  get("#mode-description").textContent = text(batch ? "batchRoadmap" : "triageRoadmap");
  mode.value = "resume";
  // A styled select closes its own list after the change, which would close a panel opened now.
  requestAnimationFrame(openRoadmap);
});
const newCheck = get<HTMLButtonElement>("#new-check");
const resetPanel = get("#reset-panel");
const confirmReset = anchor(resetPanel, newCheck, "start");
newCheck.addEventListener("click", () => {
  if (resume.value || textarea.value || busy || reading) {
    confirmReset();
    get("#reset-cancel").focus();
  } else {
    layout.restore();
    resume.focus();
  }
});
get("#reset-cancel").addEventListener("click", () => {
  resetPanel.hidePopover();
  newCheck.focus();
});
get("#reset-confirm").addEventListener("click", () => {
  resetPanel.hidePopover();
  clearFile();
  layout.restore();
  resume.value = textarea.value = "";
  updateInputs();
  stepper.go(1);
  resume.focus();
});

renderShortcutHints();
renderShortcutPage(get("#shortcut-groups"), get<HTMLInputElement>("#single-keys"));
bindShortcuts({
  run: () => run.click(),
  new: () => newCheck.click(),
  open: () => upload.click(),
  save: () => {
    const save = get<HTMLButtonElement>("#save");
    if (save.hidden) return false;
    save.click();
  },
  next: () => report.step(1),
  previous: () => report.step(-1),
  layout: () => document.querySelector<HTMLButtonElement>('button[data-layout][aria-pressed="false"]')?.click(),
  model: () => get("#model-button").click(),
  theme: () => document.querySelector<HTMLButtonElement>("[data-theme-toggle]")?.click(),
  help: () => { location.hash = "shortcuts"; },
});
setupTooltips();
setupInfoSheet();
setupBenchmarks();
setupFooterMenu();

for (const [input, id] of [[resume, "resume"], [textarea, "job"]] as const) {
  const updatePosition = () => {
    const before = input.value.slice(0, input.selectionStart);
    const line = before.split("\n").length;
    const column = before.length - before.lastIndexOf("\n");
    get(`#${id}-position`).textContent = `${text("line")} ${formatNumber(line)}, ${text("column")} ${formatNumber(column)}`;
  };
  input.addEventListener("selectionchange", updatePosition);
  input.addEventListener("focus", updatePosition);
  updatePosition();
}

updateInputs();
const url = new URL(location.href);
// Development only: open the checker with ?reset-model to forget the saved model and see the first download again.
if (import.meta.env.DEV && url.searchParams.has("reset-model")) {
  url.searchParams.delete("reset-model");
  history.replaceState(null, "", url);
  await forgetSavedModel();
}
if (url.searchParams.get("example") === "1" && !resume.value && !textarea.value) {
  url.searchParams.delete("example");
  history.replaceState(null, "", url);
  get("#try-example").click();
}
startRuntimeStatus();
bindModelStatus(models);
models.subscribe(() => {
  if (!busy) return;
  showRunProgress();
  buttons();
});
void models.init();
void setupModelPanel();
