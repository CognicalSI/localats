import type { Label } from "@cognical/localats";
import { normalizeText } from "@cognical/localats/ingest";
import { auditCopy, expandImpliedSkills, matchTechSkills, minimumYears, parseTimeline, resolveRequirements,
  scoreCoverage, skillGuard } from "@cognical/localats/rules";
import type { AuditInput, PreviewReport } from "./inference-adapter.js";

const practice = /\b(?:production|professional|commercial|enterprise|hands[- ]on)\b/i;
const weak = /\b(?:bootcamp|course(?:work)?|tutorial|class project|practice|familiar(?:ity)?|exposure|interested|eager to learn)\b/i;
const action = /\b(?:maintained|operated|deployed|built|managed|ran|shipped|migrated|led|administered|implemented)\b/i;
const production = /\b(?:production|customers?|platform|service|availability|on-call|incidents?)\b/i;

export function previewAudit({ resume, jobDescription, evaluationDate, signal }: AuditInput): PreviewReport {
  signal?.throwIfAborted();
  const text = normalizeText(typeof resume === "string" ? resume : resume.text);
  const job = normalizeText(jobDescription);
  const layout = typeof resume === "string" ? undefined : resume.pdfLayout;
  const timeline = parseTimeline(text, evaluationDate, typeof resume !== "string" && !!resume.uncertainLayout);
  const requirements = resolveRequirements(job);
  let offset = 0;
  const lines = text.split("\n").map((quote, index) => {
    const charStart = offset;
    offset += quote.length + 1;
    return { quote, charStart, charEnd: charStart + quote.length, lineNumber: index + 1,
      ids: new Set(expandImpliedSkills(matchTechSkills(quote).map(({ id }) => id))) };
  });
  const findings: PreviewReport["findings"] = requirements.map(({ reqId, quote, necessity, subSkills }) => {
    const minimum = minimumYears(quote);
    const skills = skillGuard(quote, text);
    const relevant = lines.filter(({ ids }) => subSkills.some(({ id }) => ids.has(id)));
    const direct = relevant.filter((line) => !weak.test(line.quote) &&
      (!practice.test(quote) || action.test(line.quote) && production.test(line.quote)));
    const duration = minimum === undefined ? undefined : {
      years: timeline.careerYears, required: minimum, timelineConfidence: timeline.confidence,
    };
    // Career dates alone cannot establish years of experience with a particular tool.
    let label: Label;
    if (subSkills.length) {
      const cap = skills.rules.includes("non_production_scope_cap");
      const allWork = skills.subSkills.every(({ presentInWork }) => presentInWork);
      label = allWork && !cap && direct.length > 0 ? "supported"
        : relevant.length || skills.subSkills.some(({ presentInSkillsOnly }) => presentInSkillsOnly) ? "partial" : "not_evidenced";
      if (duration && label === "supported" && (timeline.confidence !== "complete" || duration.years < duration.required)) {
        label = "partial";
      }
    } else if (duration && timeline.intervals.some(({ kind }) => kind === "work")) {
      const productionOk = !practice.test(quote) || direct.some((line) => action.test(line.quote) && production.test(line.quote));
      label = timeline.confidence === "complete" && duration.years >= duration.required && direct.length > 0 && productionOk
        ? "supported" : "partial";
    } else {
      label = relevant.length ? "partial" : "not_evidenced";
    }
    if (skills.denials.length) label = "contradicted";
    const timelineLines = duration ? lines.filter((line) => timeline.intervals.some((range) =>
      range.kind === "work" && range.charStart >= line.charStart && range.charStart < line.charEnd)) : [];
    const evidenceSpans: PreviewReport["findings"][number]["evidenceSpans"] = skills.denials.length ? skills.denials
      : [...new Set([...direct, ...relevant, ...timelineLines])].slice(0, 3)
        .map(({ ids: _ids, ...span }) => ({ ...span, source: "rule" }));
    return { reqId, text: quote, necessity, label, ...(duration ? { duration } : {}), evidenceSpans,
      subSkills: skills.subSkills };
  });
  const copyAudit = auditCopy(text, job, requirements, findings);
  for (const finding of findings) {
    if (!copyAudit.flaggedRequirementIds.includes(finding.reqId)) continue;
    finding.label = "partial";
  }
  const hiddenText = typeof resume !== "string" && !!resume.hiddenTextDetected;
  const warnings = [...(typeof resume === "string" ? [] : resume.warnings ?? [])];
  if (hiddenText && !warnings.includes("hidden_text_detected")) warnings.push("hidden_text_detected");
  return {
    schemaVersion: "localats.audit.v1", model: { id: "localats-v1-preview", version: "1.1.0",
      backend: "preview", runtime: "preview", sha256: "0".repeat(64) }, evaluationDate, findings, timeline, copyAudit,
    documentDiagnostics: { resumeWords: text.match(/\S+/g)?.length ?? 0, resumeTokens: 0, jdTokens: 0,
      windowCount: 0, scoredRequirements: findings.length, omittedRequirements: 0, omittedMandatoryCount: 0,
      coverageComplete: true, pdfLayout: layout, ...(hiddenText ? { hiddenTextDetected: true } : {}), warnings },
    score: scoreCoverage(findings, "strict", { coverageComplete: timeline.confidence === "complete" }),
  };
}
