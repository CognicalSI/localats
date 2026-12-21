import type { Duration, Interval, Label, Timeline } from "../types.js";
import { expandImpliedSkills, matchTechSkills } from "../structure/tech-skills.js";

const ones = "one two three four five six seven eight nine".split(" ");
const teens = "ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(" ");
const tens = "twenty thirty forty fifty sixty seventy eighty ninety".split(" ");
const amount = `(?:[0-9]+(?:\\.[0-9]+)?|(?:${tens.join("|")})(?:[ \\t-]+(?:${ones.join("|")}))?|(?:${[...ones, ...teens].join("|")}))`;
const quantity = `(?:\\b${amount}(?:\\s*\\(${amount}\\))?|\\(${amount}\\))`;
const years = () => new RegExp(
  `(${quantity})(?:\\s*(?:[-–—−]|\\bto\\b)\\s*${quantity}|\\s*\\+|\\s+or\\s+more)?\\s*(years?|yrs?|months?|mos?)\\b`,
  "gi",
);
const negativeTail = /(?:\bup\s+to|\bwithin(?:\s+(?:the|last|past))*|\bover\s+the\s+(?:last|past)|\bduring\s+the\s+(?:last|past)|\bin\s+the\s+(?:last|past)|\bfor\s+the\s+(?:last|past)|\b(?:for\s+a\s+)?duration\s+of|\bcelebrat(?:e|es|ed|ing)|\banniversary|\bafter|\bbefore|\bnext|\bevery|\bper)$/i;
const negativeHead = /^\s*[-]?\s*(?:old\b|of\s+age\b|ago\b|degree\b|diploma\b|bachelor|master|ph\.?d|warranty\b|contract\b|program\b|course\b|curriculum\b|anniversary\b)/i;

const verifiedTenureClause = new RegExp(
  "^\\s*(?:(?:at\\s+least|minimum(?:\\s+of)?|over|more\\s+than)\\s+)?" +
  "(?:[0-9]+(?:\\.[0-9]+)?|(?:twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)(?:[ \\t-]+(?:one|two|three|four|five|six|seven|eight|nine))?|" +
  "(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen))" +
  "\\s*(?:\\+|\\s+or\\s+more)?\\s*(?:years?|yrs?)\\s+(?:of\\s+)?" +
  "(?:(?:hands[\\s-]?on|professional|production|commercial|industry|working|relevant|engineering|software|technical)\\s+){0,4}" +
  "experience\\s+(?:with|in|of|using)\\s+[^\\n.;!?]+[.!]?\\s*$", "i",
);
const unverifiedTenureExtra = /\b(?:including|includes|plus|preferred|preferably|ideally|desirable|degree|bachelor|master|phd|doctorate|equivalent|such\s+as|e\.g\.|i\.e\.|as\s+well\s+as|and\s+(?:experience|knowledge|ability|familiarity|proficiency)|building|developing|designing|leading|managing|supporting|operating)\b/i;
function cleanVerifiedTenureClause(text: string): boolean {
  return verifiedTenureClause.test(text) && !unverifiedTenureExtra.test(text);
}

export interface TenureContext {
  resume?: string;
  requiredSkillIds?: string[];
  denied?: boolean;
}

function matchValue(match: RegExpExecArray): { value: number; unit: string } | undefined {
  const quantity = match[1];
  const unit = (match[2] ?? "years").toLowerCase();
  const before = match.input.slice(0, match.index).trimEnd();
  const after = match.input.slice(match.index + match[0].length);
  if (negativeTail.test(before) || negativeHead.test(after)) return undefined;
  const value = (quantity.startsWith("(") ? quantity.slice(1, -1) : quantity.split("(")[0].trim()).toLowerCase();
  let number: number;
  if (/^[0-9]/.test(value)) number = Number(value);
  else {
    const [first, last] = value.split(/[ \t-]+/);
    const tensIndex = tens.indexOf(first);
    if (tensIndex >= 0) number = (tensIndex + 2) * 10 + (last ? ones.indexOf(last) + 1 : 0);
    else number = ones.includes(first) ? ones.indexOf(first) + 1 : teens.indexOf(first) + 10;
  }
  if (!Number.isFinite(number)) return undefined;
  return { value: /^m(?:o|on)/.test(unit) ? number / 12 : number, unit };
}

function yearMatches(text: string): { value: number }[] {
  const matches: { value: number }[] = [];
  const pattern = years();
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    const parsed = matchValue(match);
    if (parsed) matches.push({ value: parsed.value });
    if (match.index === pattern.lastIndex) pattern.lastIndex++;
  }
  return matches;
}

export function minimumYears(text: string): number | undefined {
  return yearMatches(text)[0]?.value;
}

export const alternative = (text: string) => /\b(?:degree|bachelor|master|doctorate|phd|diploma)\b/i.test(text) &&
  /\b(?:or(?!\s+more\b)|equivalent|in lieu)\b/i.test(text);

function unionMonths(intervals: Interval[]): number {
  let end = 0;
  let months = 0;
  for (const row of [...intervals].sort((a, b) => a.startMonth - b.startMonth)) {
    months += Math.max(0, row.endMonth - Math.max(end, row.startMonth));
    end = Math.max(end, row.endMonth);
  }
  return months;
}

const roleTerm = /\b(?:engineer(?:ing)?|developer|manager|management|designer|analyst|consultant|lead|leadership|tester|specialist|instructor|professor|researcher|founder|director|officer|cto|staff|intern(?:ship)?|associate|technician|architect|software|backend|frontend|full[- ]stack|data|devops|platform|security|support|sales|cashier|operations|finance|design|product)\b/gi;

function roleBlock(resume: string, allIntervals: Interval[], row: Interval): string {
  const lineStart = resume.lastIndexOf("\n", row.charStart - 1) + 1;
  const lineEndIndex = resume.indexOf("\n", row.charStart);
  const lineEnd = lineEndIndex === -1 ? resume.length : lineEndIndex;
  const sameLineBefore = allIntervals.filter((entry) => entry.charStart < row.charStart && entry.charEnd > lineStart)
    .sort((a, b) => a.charStart - b.charStart).at(-1);
  const next = allIntervals.find((entry) => entry.charStart > row.charStart);
  let start = sameLineBefore ? Math.max(lineStart, sameLineBefore.charEnd) : lineStart;
  let end: number;
  if (next && next.charStart < lineEnd) end = next.charStart;
  else if (next) end = Math.max(row.charEnd, resume.lastIndexOf("\n", next.charStart - 1) + 1);
  else end = resume.length;
  if (!sameLineBefore && start > 0) {
    const previousEnd = start - 1;
    const previousStart = resume.lastIndexOf("\n", previousEnd - 1) + 1;
    const previous = resume.slice(previousStart, previousEnd);
    if (previous && !/^\s*(?:[-*•]|[0-9]+[.)])\s+/.test(previous) && !/[.!?]\s*$/.test(previous) &&
        !allIntervals.some((entry) => entry.charStart >= previousStart && entry.charStart < start)) {
      const terms = previous.match(roleTerm);
      if (terms?.length) start = previousStart;
    }
  }
  return resume.slice(Math.max(0, start), Math.max(row.charEnd, end));
}

function verifiedWorkYears(requirement: string, timeline: Timeline, resume: string, requiredIds: string[]): number {
  const work = timeline.intervals.filter(({ kind }) => kind === "work");
  if (!work.length) return 0;
  const allIntervals = [...timeline.intervals, ...timeline.excludedIntervals]
    .sort((a, b) => a.charStart - b.charStart);
  if (requiredIds.length) {
    const matching: Interval[] = [];
    for (const row of work) {
      const block = roleBlock(resume, allIntervals, row);
      const present = new Set(expandImpliedSkills(matchTechSkills(block).map(({ id }) => id)));
      if (requiredIds.every((id) => present.has(id))) matching.push(row);
    }
    return unionMonths(matching) / 12;
  }
  const rawTerms = requirement.toLowerCase().match(roleTerm) ?? [];
  const terms = Array.from(new Set(rawTerms.map((term) =>
    term.replace(/^engineering$/, "engineer").replace(/^management$/, "manager").replace(/^leadership$/, "lead"))));
  if (!terms.length) return 0;
  const matching = work.filter((row) => {
    const block = roleBlock(resume, allIntervals, row).toLowerCase();
    return terms.some((term) => block.includes(term));
  });
  return unionMonths(matching) / 12;
}

export function tenureGuard(label: Label, text: string, timeline: Timeline, context: TenureContext = {}): { label: Label; duration?: Duration; rule?: string } {
  const matches = yearMatches(text);
  const minimum = matches[0]?.value;
  if (minimum === undefined) return { label };
  const duration = { years: timeline.careerYears, required: minimum, timelineConfidence: timeline.confidence };
  const totalYears = timeline.careerYears + timeline.internshipYears;
  if (label === "supported" || label === "partial") {
    if (timeline.confidence === "complete" && !alternative(text)) {
      if (totalYears < minimum * 0.85 && (timeline.careerYears <= 0 || context.denied)) {
        return { label: "contradicted", duration, rule: "tenure_contradiction" };
      }
      if (label === "supported" && timeline.careerYears < minimum) {
        return { label: "partial", duration, rule: "tenure_shortfall" };
      }
    }
  } else if (label === "contradicted" && !context.denied && timeline.confidence === "complete" &&
      !alternative(text) && matches.length === 1 && context.resume) {
    const requiredIds = Array.from(new Set(context.requiredSkillIds ?? matchTechSkills(text).map(({ id }) => id)));
    if (verifiedWorkYears(text, timeline, context.resume, requiredIds) >= minimum) {
      if (requiredIds.length && cleanVerifiedTenureClause(text)) {
        return { label: "supported", duration, rule: "tenure_verified_work_rescue" };
      }
      return { label: "partial", duration, rule: "tenure_verified_work_rescue" };
    }
  }
  return { label, duration };
}
