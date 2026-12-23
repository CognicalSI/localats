import type { AuditResult, Finding } from "../engine/inference-adapter.js";
import { formatNumber, formatPercent, text } from "../i18n";

const number = (value: number) => formatNumber(Math.round(value * 100) / 100);
const ruleLabels: Record<string, string> = {
  tenure_shortfall: "Tenure below minimum",
  tenure_contradiction: "Tenure contradiction",
  tenure_verified_work_rescue: "Verified work duration rescue",
  non_production_scope_cap: "Non-production evidence capped",
  explicit_skill_denial: "Explicit skill denial",
  jd_copy_cap: "Copied evidence capped",
};

export function timelineSummary({ timeline }: AuditResult) {
  return `Career ${number(timeline.careerYears)} years · Internship ${number(timeline.internshipYears)} years · Timeline ${timeline.confidence}`;
}

export function findingDetails(finding: Finding, engine: AuditResult["engine"]) {
  const detail = document.createDocumentFragment();
  if (finding.subSkills.length) {
    const skills = document.createElement("ul");
    skills.className = "skill-pills";
    skills.setAttribute("aria-label", "Skills in this requirement");
    for (const skill of finding.subSkills) {
      const item = document.createElement("li");
      const state = skill.presentInWork ? "Work evidence" : skill.presentInSkillsOnly ? "Skills section only" : "No direct mention";
      item.textContent = `${skill.label} · ${state}`;
      skills.append(item);
    }
    detail.append(skills);
  }
  if (engine !== "preview" && finding.trace) {
    const { neuralLabel, finalLabel, rulesApplied } = finding.trace;
    const trace = document.createElement("p");
    trace.className = "finding-trace";
    const rules = rulesApplied.map((rule) => ruleLabels[rule] ??
      (rule.startsWith("major_version_mismatch:") ? "Major version mismatch" : rule.replaceAll("_", " ")));
    trace.textContent = [`Model: ${text(neuralLabel)}`, ...rules, `Final: ${text(finalLabel)}`].join(" → ");
    detail.append(trace);
  }
  return detail;
}

export function evidenceAttention(span: Finding["evidenceSpans"][number], engine: AuditResult["engine"]) {
  if (engine === "preview" || span.source !== "neural" || span.attentionMass === undefined) return "";
  return `${formatPercent(Math.round(100 * span.attentionMass))} reader attention`;
}
