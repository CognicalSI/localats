import "./audit-details.css";
import { evidenceAttention, findingDetails, timelineSummary } from "./audit-details.js";
import type { AuditResult, Finding } from "../engine/inference-adapter";
import type { CopyPenalty } from "../engine/inference-adapter";
import type { Span as TextSpan } from "@cognical/localats";
import { NECESSITY_WEIGHTS } from "@cognical/localats/rules";
import type { Necessity } from "@cognical/localats";
type ScoreBreakdownItem = AuditResult["coverage"]["breakdown"][number];
import { format, formatNumber, formatPercent, text } from "../i18n";
import { auditModeNotice, feedbackHref } from "./report-mode";
import { icon, make } from "./dom";
import { createEvidenceViewer } from "./evidence-viewer";

const contextLimit = 140;
const strongThreshold = 80;
const closeThreshold = 65;
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
const ease = "cubic-bezier(.2, .8, .2, 1)";
/** Points lost to a partial match sit beside the earned edge, then missing items, then contradictions. */
const lostOrder: Record<Finding["label"], number> = { partial: 0, not_evidenced: 1, contradicted: 2, supported: 3 };

type Piece = ScoreBreakdownItem & { points: number; kind: "earned" | "lost" };
/** What to strengthen comes in the order it matters: required before preferred, then contradictions, missing items and partial ones. */
const gapSeverity: Record<Finding["label"], number> = { contradicted: 0, not_evidenced: 1, partial: 2, supported: 3 };
const necessityOrder: Record<Necessity, number> = { required: 0, preferred: 1 };
const byNeed = (rows: Finding[]) => [...rows].sort((a, b) =>
  necessityOrder[a.necessity] - necessityOrder[b.necessity] || gapSeverity[a.label] - gapSeverity[b.label]);
type Section = { key: "toStrengthen" | "supported"; rows: Finding[] };

/** Splits the requirements into what to strengthen and what the résumé already supports. */
function sections(findings: readonly Finding[]): Section[] {
  const all: Section[] = [
    { key: "toStrengthen", rows: byNeed(findings.filter(({ label }) => label !== "supported")) },
    { key: "supported", rows: byNeed(findings.filter(({ label }) => label === "supported")) },
  ];
  return all.filter(({ rows }) => rows.length);
}

/** The score a requirement would add if the résumé fully supported it. */
function gainOf({ coverage }: AuditResult, reqId: string) {
  const item = coverage.breakdown.find((entry) => entry.reqId === reqId);
  return item && coverage.totalWeight ? Math.round(((item.weight - item.earned) / coverage.totalWeight) * 100) : 0;
}

function warningNotice(code: string): { title: string; body: string; warning: string } | undefined {
  if (code === "jd_trimmed") return { title: text("jdTrimmedTitle"), body: text("jdTrimmedBody"), warning: code };
  if (code === "requirements_outside_model_context") return { title: text("requirementsOutsideTitle"), body: text("requirementsOutsideBody"), warning: code };
  if (code === "hidden_text_detected") return { title: text("hiddenTextTitle"), body: text("hiddenTextBody"), warning: code };
  return undefined;
}

/** What the copy guard and document diagnostics found, as a title and what to do about it. */
function copyNotices({ copied, stuffed, warnings }: Pick<AuditResult, "copied" | "stuffed" | "warnings">) {
  const notices: { title: string; body: string; warning?: string }[] = [
    ...(copied ? [{ title: text("jobCopiedTitle"), body: text("jobCopied") }] : []),
    ...(stuffed ? [{ title: text("stuffedTitle"), body: text("stuffed") }] : []),
  ];
  for (const code of new Set(warnings)) {
    const notice = warningNotice(code);
    if (notice) notices.push(notice);
  }
  return notices;
}

/** The verdict's colour, shared by its dot and the points bar: green at 80+, teal when close (65–79), amber for partial (50–64), red below 50. */
function scoreLevel({ strongMatch, matchScore }: AuditResult["coverage"]) {
  if (strongMatch || matchScore >= strongThreshold) return "strong";
  if (matchScore >= closeThreshold) return "close";
  return matchScore >= 50 ? "fair" : "weak";
}

/**
 * Names the result and says what would change it: how many required items fall short, and the score the
 * résumé would reach with all of them supported.
 */
function verdict({ coverage }: AuditResult) {
  if (coverage.strongMatch) return { title: text("strongMatch"), reason: text("reasonStrong") };
  const title = text(
    coverage.matchScore >= strongThreshold ? "almostStrong"
      : coverage.matchScore >= closeThreshold ? "closeMatch"
        : coverage.matchScore >= 50 ? "notStrongYet"
          : "weakMatch",
  );
  const count = coverage.mandatoryGaps.length;
  if (!count) return { title, reason: text("reasonPreferred") };
  const gaps = count === 1 ? text("gapsOne") : format("gapsMany", { count: formatNumber(count) });
  const open = new Set(coverage.mandatoryGaps.map(({ reqId }) => reqId));
  const reachable = coverage.breakdown.reduce((sum, item) => sum + (open.has(item.reqId) ? item.weight : item.earned), 0);
  const projected = coverage.totalWeight ? Math.round((reachable / coverage.totalWeight) * 100) : 0;
  const score = formatPercent(projected);
  return { title, reason: format(projected >= strongThreshold ? "reasonReach" : "reasonPartway", { gaps, score }) };
}

const lineAt = (source: string, offset: number) => source.slice(0, offset).split("\n").length;

function lineReference(source: string, span: TextSpan) {
  const first = lineAt(source, span.charStart);
  const last = lineAt(source, span.charEnd - 1);
  return first === last
    ? format("lineRef", { line: formatNumber(first) })
    : format("linesRef", { first: formatNumber(first), last: formatNumber(last) });
}

function penaltyNotes(resume: string, penalties: readonly CopyPenalty[] = []): string[] {
  return [...new Set(penalties.map(({ reason, span }) => format(
    reason === "verbatim" ? "verbatimCapped" : "stuffingCapped",
    { lines: lineReference(resume, span) },
  )))];
}

/** Quotes the résumé line around a span, with the span itself highlighted. */
function evidenceFigure(resume: string, span: TextSpan) {
  const figure = make("figure", "", "evidence");
  const quote = make("blockquote");
  if (resume.slice(span.charStart, span.charEnd) === span.quote) {
    const lineStart = resume.lastIndexOf("\n", span.charStart - 1) + 1;
    const lineEnd = resume.indexOf("\n", span.charEnd);
    let before = resume.slice(lineStart, span.charStart).replace(/^\s*(?:[-–•*·▪]\s+)?/, "");
    let after = resume.slice(span.charEnd, lineEnd === -1 ? undefined : lineEnd).trimEnd();
    if (before.length > contextLimit) before = `…${before.slice(-contextLimit).trimStart()}`;
    if (after.length > contextLimit) after = `${after.slice(0, contextLimit).trimEnd()}…`;
    quote.append(before, make("mark", span.quote), after);
    figure.append(quote, make("figcaption", lineReference(resume, span)));
  } else {
    quote.append(make("mark", span.quote ?? ""));
    figure.append(quote);
  }
  return figure;
}

export function createReport() {
  const region = document.querySelector<HTMLElement>(".report")!;
  const get = <T extends Element = HTMLElement>(selector: string) => region.querySelector<T>(selector)!;
  const results = get(".results");
  const findings = get("#findings");
  const score = get("#score");
  const evidence = createEvidenceViewer();
  let current: AuditResult | undefined;
  let resume = "";
  let frame = 0;
  const resumePane = document.querySelector("#canonical")?.closest<HTMLElement>(".pane");

  /** Tints the résumé highlights with the status of the requirement they belong to. */
  function showEvidence(finding: Finding, openSheet: boolean) {
    if (resumePane) resumePane.dataset.label = finding.label;
    evidence.show(resume, finding.evidenceSpans, openSheet, finding.text);
  }

  function hideEvidence() {
    delete resumePane?.dataset.label;
    evidence.update(resume);
  }

  function durationMeter({ years, required }: NonNullable<Finding["duration"]>) {
    if (years === null) return make("p", format("yearsRequired", {
      years: `${formatNumber(required)} ${text("years")}`,
    }), "caption");
    const scale = Math.max(years, required) * 1.15 || 1;
    const meter = make("div", "", "duration");
    const labels = make("p", "", "duration-labels");
    const found = make("span");
    found.append(make("b", `${formatNumber(Math.round(years * 10) / 10)} ${text("years")}`), ` ${text("yearsFound")}`);
    labels.append(found, make("span", format("yearsRequired", { years: `${formatNumber(required)} ${text("years")}` })));
    const track = make("div", "", "duration-track");
    const fill = make("i", "", "duration-fill");
    fill.style.inlineSize = `${(years / scale) * 100}%`;
    const mark = make("i", "", "duration-mark");
    mark.style.insetInlineStart = `${(required / scale) * 100}%`;
    track.append(fill, mark);
    meter.append(labels, track);
    return meter;
  }

  function countedDates(duration?: Finding["duration"]) {
    return duration?.intervals?.map(({ charStart, charEnd }) => resume.slice(charStart, charEnd)) ?? [];
  }

  function findingRow(finding: Finding, index: number) {
    const row = make("details", "", "finding");
    row.name = "requirement";
    row.id = `finding-${finding.reqId}`;
    row.dataset.label = finding.label;
    row.style.setProperty("--i", String(Math.min(index, 12)));
    const summary = make("summary");
    const glyph = make("i", "", "glyph");
    glyph.setAttribute("aria-hidden", "true");
    const meta = make("span", text(finding.necessity), "finding-meta");
    if (finding.label !== "supported") meta.append(" · ", make("span", text(finding.label), "finding-state"));
    summary.append(glyph, make("span", finding.text, "req"), meta);
    if (finding.label !== "supported" && current) {
      const gain = gainOf(current, finding.reqId);
      const value = make("span", format("gain", { score: formatPercent(gain) }), "finding-gain");
      value.dataset.tip = format("gainTip", { score: formatPercent(gain) });
      summary.append(value);
    }

    const body = make("div", "", "finding-body");
    body.append(findingDetails(finding, current?.engine ?? "preview"));
    if (finding.sourceItem) body.append(make("p", finding.sourceItem.quote, "caption"));
    if (finding.duration) body.append(durationMeter(finding.duration));
    const ranges = countedDates(finding.duration);
    if (ranges.length) {
      const list = make("ul", "", "caption");
      list.append(...ranges.map((range) => make("li", range)));
      body.append(make("p", text("countedDates"), "caption"), list);
    }
    if (finding.explanation) body.append(make("p", finding.explanation, "caption"));
    for (const span of finding.evidenceSpans) {
      const figure = evidenceFigure(resume, span);
      const attention = evidenceAttention(span, current?.engine ?? "preview");
      if (attention) figure.append(make("small", attention, "caption"));
      body.append(figure);
    }
    for (const explanation of penaltyNotes(resume, finding.copyPenalties)) {
      const note = make("p", "", "note");
      note.append(icon("alert"), explanation);
      body.append(note);
    }
    if (!finding.evidenceSpans.length && !finding.explanation) body.append(make("p", text(current?.engine === "preview" ? "noEvidence" : "modelNoEvidence"), "caption"));

    const weight = NECESSITY_WEIGHTS[finding.necessity];
    const earned = current?.coverage.breakdown.find(({ reqId }) => reqId === finding.reqId)?.earned ?? 0;
    const foot = make("div", "", "finding-foot");
    foot.append(make("span", `${text(finding.necessity)} · ${format("earned", { earned: formatNumber(earned), weight: formatNumber(weight) })}`));
    if (finding.evidenceSpans.length) {
      const view = make("button", "", "link-button");
      view.type = "button";
      view.append(make("span", text("showEvidence")), icon("arrow"));
      view.addEventListener("click", () => showEvidence(finding, true));
      foot.append(view);
    }
    body.append(foot);

    row.addEventListener("toggle", () => {
      if (row.open && row.isConnected) {
        showEvidence(finding, false);
        row.scrollIntoView({ block: "nearest", behavior: reducedMotion.matches ? "auto" : "smooth" });
      } else if (!findings.querySelector("details[open]")) hideEvidence();
    });
    row.append(summary, body);
    return row;
  }

  /** Lists what to strengthen first, each with the score it would add, then what the résumé supports. */
  function renderFindings() {
    if (!current) return;
    hideEvidence();
    let index = 0;
    findings.replaceChildren(...sections(current.findings).map(({ key, rows }) => {
      const section = make("section", "", "group");
      section.dataset.group = key;
      const head = make("header", "", "group-head");
      const title = make("h3", text(key));
      title.id = `group-${key}`;
      section.setAttribute("aria-labelledby", title.id);
      head.append(title, make("small", formatNumber(rows.length)));
      if (key === "toStrengthen") head.append(make("span", text("ifSupported"), "group-aside"));
      section.append(head, ...rows.map((row) => findingRow(row, index++)));
      return section;
    }));
  }

  /** Opens a requirement from the points bar. */
  function reveal(reqId: string) {
    const row = findings.querySelector<HTMLDetailsElement>(`#finding-${CSS.escape(reqId)}`);
    if (!row) return;
    row.open = true;
    row.querySelector("summary")!.focus({ preventScroll: true });
  }

  const pointsLine = ({ coverage }: AuditResult) =>
    format("pointsOf", { earned: formatNumber(coverage.earnedWeight), total: formatNumber(coverage.totalWeight) });

  function setScore(value: number) {
    score.replaceChildren(formatNumber(Math.round(value)), make("span", "%", "unit"));
  }

  /** Counts the figure up while the points bar draws in, so the number and the bar land together. */
  function animateScore(target: number) {
    cancelAnimationFrame(frame);
    const track = get("#points-track");
    if (reducedMotion.matches || target === 0) {
      setScore(target);
      return;
    }
    const rtl = getComputedStyle(track).direction === "rtl";
    track.animate([{ clipPath: rtl ? "inset(0 0 0 100%)" : "inset(0 100% 0 0)" }, { clipPath: "inset(0)" }], { duration: 1000, easing: ease });
    const start = performance.now();
    const duration = 900;
    const step = (now: number) => {
      const progress = Math.min(1, (now - start) / duration);
      setScore(target * (1 - (1 - progress) ** 4));
      if (progress < 1) frame = requestAnimationFrame(step);
    };
    setScore(0);
    frame = requestAnimationFrame(step);
  }

  /**
   * Draws every requirement's points on one bar: earned points first, in ink, so their edge lands on the
   * score and meets the strong-match tick, then the points each requirement lost. Hovering a piece names it,
   * and clicking opens its row.
   */
  function renderPoints(result: AuditResult) {
    const { coverage, findings: rows } = result;
    const track = get("#points-track");
    const names = new Map(rows.map((row) => [row.reqId, row.text]));
    const earned: Piece[] = coverage.breakdown.filter((item) => item.earned > 0)
      .map((item): Piece => ({ ...item, points: item.earned, kind: "earned" }))
      .sort((a, b) => b.credit - a.credit);
    const lost: Piece[] = coverage.breakdown.filter((item) => item.weight > item.earned)
      .map((item): Piece => ({ ...item, points: item.weight - item.earned, kind: "lost" }))
      .sort((a, b) => lostOrder[a.label] - lostOrder[b.label]);
    const pieces = [...earned, ...lost];
    const total = coverage.totalWeight || 1;
    let start = 0;
    track.replaceChildren(...pieces.map((piece, index) => {
      const element = make("i", "", "piece");
      element.dataset.kind = piece.kind;
      element.dataset.label = piece.label;
      element.dataset.req = piece.reqId;
      element.dataset.tip = `${names.get(piece.reqId) ?? ""} · ${text(piece.label)} · ${format("earned", { earned: formatNumber(piece.earned), weight: formatNumber(piece.weight) })}`;
      element.style.insetInlineStart = `${(start / total) * 100}%`;
      const width = (piece.points / total) * 100;
      // A 2px seam separates pieces without shifting them, so the ink edge stays exactly on the score.
      element.style.inlineSize = index === pieces.length - 1 ? `${width}%` : `max(1px, calc(${width}% - 2px))`;
      start += piece.points;
      return element;
    }));
    get("#points-threshold").style.insetInlineStart = `${strongThreshold}%`;
    get("#threshold-label").style.insetInlineEnd = `${100 - strongThreshold}%`;
    get("#points-line").textContent = pointsLine(result);
  }

  /** Lights both halves of a partly supported requirement together, and opens its row on click. */
  function bindPoints() {
    const track = get("#points-track");
    const pieceAt = (event: Event) => (event.target as Element).closest<HTMLElement>(".piece");
    track.addEventListener("pointerover", (event) => {
      const reqId = pieceAt(event)?.dataset.req;
      track.toggleAttribute("data-hovering", Boolean(reqId));
      for (const piece of track.querySelectorAll<HTMLElement>(".piece")) piece.toggleAttribute("data-active", piece.dataset.req === reqId);
    });
    track.addEventListener("pointerleave", () => track.removeAttribute("data-hovering"));
    track.addEventListener("click", (event) => {
      const reqId = pieceAt(event)?.dataset.req;
      if (reqId) reveal(reqId);
    });
  }
  bindPoints();

  function render(result: AuditResult, source: string) {
    let timeline = document.querySelector<HTMLElement>("#timeline-summary");
    if (!timeline) {
      timeline = document.createElement("p");
      timeline.id = "timeline-summary";
      timeline.className = "timeline-summary";
      get("#verdict").parentElement?.append(timeline);
    }
    timeline.textContent = timelineSummary(result);
    get(".empty").hidden = true;
    results.hidden = false;
    get("#save").hidden = false;
    results.scrollTop = 0;
    current = result;
    get("#audit-limitations").textContent = text(result.engine === "preview" ? "limitations" : "modelLimitations");
    const mode = get("#audit-mode");
    const notice = auditModeNotice(result.engine);
    if (notice) {
      mode.hidden = false;
      mode.dataset.engine = notice.dataEngine;
      get("#audit-mode-title").textContent = text(notice.titleKey);
      get("#audit-mode-body").textContent = text(notice.bodyKey);
    } else {
      mode.hidden = true;
      delete mode.dataset.engine;
    }
    const feedback = get<HTMLAnchorElement>("#feedback-link");
    feedback.href = feedbackHref(result.engine);
    feedback.textContent = text("feedbackLink");
    resume = source;
    const { coverage } = result;
    get(".summary").dataset.level = scoreLevel(coverage);
    const { title, reason } = verdict(result);
    get("#verdict").textContent = title;
    get("#verdict-reason").textContent = reason;
    renderPoints(result);
    animateScore(coverage.matchScore);
    get<HTMLDetailsElement>(".score-help").open = false;
    get("#copy-status").replaceChildren(...copyNotices(result).map(({ title, body, warning }) => {
      const notice = make("div", "", "notice");
      if (warning) notice.dataset.warning = warning;
      const copy = make("div");
      copy.append(make("p", title, "notice-title"), make("p", body));
      notice.append(icon("alert"), copy);
      return notice;
    }));
    renderFindings();
  }

  get("#save").addEventListener("click", () => {
    if (!current) return;
    const { coverage, engine } = current;
    const runtime = engine === "preview" ? text("preview") : `ONNX · ${engine.toUpperCase()}`;
    const lines = [
      `LocalATS · ${runtime} · ${new Date().toLocaleDateString()}`,
      `${formatPercent(coverage.matchScore)} · ${verdict(current).title}`,
      timelineSummary(current),
      verdict(current).reason,
      pointsLine(current),
      ...copyNotices(current).map(({ title, body }) => `${title}: ${body}`),
    ];
    for (const { key, rows } of sections(current.findings)) {
      lines.push("", text(key).toUpperCase());
      for (const finding of rows) {
        const earned = coverage.breakdown.find(({ reqId }) => reqId === finding.reqId)?.earned ?? 0;
        const points = format("earned", { earned: formatNumber(earned), weight: formatNumber(NECESSITY_WEIGHTS[finding.necessity]) });
        lines.push("", finding.text, `${text(finding.necessity)} · ${text(finding.label)} · ${points}`);
        if (finding.sourceItem) lines.push(finding.sourceItem.quote);
        if (finding.explanation) lines.push(finding.explanation);
        const ranges = countedDates(finding.duration);
        if (ranges.length) lines.push(text("countedDates"), ...ranges.map((range) => `- ${range}`));
        for (const span of finding.evidenceSpans) lines.push(`${lineReference(resume, span)} · “${span.quote}”`);
        lines.push(...penaltyNotes(resume, finding.copyPenalties));
        if (!finding.evidenceSpans.length) lines.push(text(engine === "preview" ? "noEvidence" : "modelNoEvidence"));
      }
    }
    lines.push("", text("how"), text("credit"), text(engine === "preview" ? "limitations" : "modelLimitations"));
    const link = make("a");
    link.download = "LocalATS-report.txt";
    link.href = URL.createObjectURL(new Blob([lines.join("\n")], { type: "text/plain;charset=utf-8" }));
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  });

  /** Moves to the next or previous requirement and opens it, so its evidence shows in the résumé. */
  function step(direction: 1 | -1) {
    const rows = [...findings.querySelectorAll<HTMLDetailsElement>("details.finding")];
    if (results.hidden || !rows.length) return false;
    const active = document.activeElement;
    let index = rows.findIndex((row) => row.contains(active));
    if (index === -1) index = rows.findIndex((row) => row.open);
    const next = rows[index === -1 ? (direction > 0 ? 0 : rows.length - 1) : Math.min(rows.length - 1, Math.max(0, index + direction))];
    next.open = true;
    next.querySelector("summary")!.focus({ preventScroll: true });
    next.scrollIntoView({ block: "nearest", behavior: reducedMotion.matches ? "auto" : "smooth" });
    return true;
  }

  function clear() {
    if (!current) return;
    cancelAnimationFrame(frame);
    const tooltip = document.querySelector<HTMLElement>(".tooltip");
    const label = tooltip?.querySelector("span")?.textContent;
    if (tooltip && label && [...region.querySelectorAll<HTMLElement>("[data-tip]")].some((item) => item.dataset.tip === label)) {
      if (tooltip.matches(":popover-open")) tooltip.hidePopover();
      tooltip.replaceChildren();
    }
    const track = get("#points-track");
    track.getAnimations().forEach((animation) => animation.cancel());
    track.replaceChildren();
    track.removeAttribute("data-hovering");
    for (const selector of ["#score", "#verdict", "#verdict-reason", "#points-line", "#copy-status",
      "#audit-mode-title", "#audit-mode-body"]) get(selector).replaceChildren();
    region.querySelector("#timeline-summary")?.remove();
    get(".summary").removeAttribute("data-level");
    get("#audit-mode").removeAttribute("data-engine");
    get("#feedback-link").removeAttribute("href");
    get(".empty").hidden = false;
    results.hidden = true;
    get("#save").hidden = true;
    current = undefined;
    get("#audit-limitations").textContent = text("limitations");
    get("#audit-mode").hidden = true;
    resume = "";
    findings.replaceChildren();
    delete resumePane?.dataset.label;
    evidence.update("");
  }

  return { render, clear, step };
}
