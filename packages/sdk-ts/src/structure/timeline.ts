import type { Interval, Timeline } from "../types.js";
import { parseDateRanges } from "./date-parser.js";

const education = /\b(?:bachelor|master(?:'s)? degree|associate(?:'s)? degree|doctoral|doctorate|degree|b\.?\s?s\.?|m\.?\s?s\.?|b\.?\s?a\.?|m\.?\s?a\.?|b\.?\s?(?:tech|sc|eng|a)\b|m\.?\s?(?:tech|sc|eng|ba)\b|ph\.?\s?d|mba|diploma|gpa|graduated|class of|coursework|high school)\b/i;
const institution = /\b(?:university|college|institute(?: of technology)?|school|academy|polytechnic|stanford|harvard|berkeley|oxford|cambridge|massachusetts institute|california institute|carnegie mellon|georgia institute|université|universität)\b/i;
const certification = /\b(?:certified|certifications?|licenses?|credentials?|expires|valid through)\b/i;
const nonWork = /\b(?:volunteer(?:ing)?|career break|unpaid leave|sabbatical)\b/i;
const role = /\b(?:engineer|developer|manager|designer|analyst|consultant|trainee|lead|tester|specialist|instructor|professor|researcher|founder|director|officer|cto|staff|intern|associate|technician|architect)\b/i;
const bullet = /^\s*(?:[-*•▪◦‣]|[0-9]+[.)])\s+/;
const intern = /\bintern(?:ship)?\b/i;
const heading = /^(?:(?:professional|work|career|employment|relevant|technical) )?(experience|employment|work history|career history|education|academic background|certifications?|licenses?|(?:technical |core )?skills|projects|volunteering|awards|summary|languages)\s*:?$/i;
const work = /(?:experience|employment|history)$/i;
const careerBreak = /\b(?:career break|unpaid leave|sabbatical)\b/i;
const sectionMarker = /\b(?:(?:professional|work|career|employment|relevant|technical)\s+)?(?:experience|employment|work history|career history|education|academic background|certifications?|licenses?|skills|projects|volunteering|awards|summary|languages)\s*:/gi;
const sentenceEnd = /[.!?]["')\]]*/g;
const abbreviation = /(?:\b(?:(?:e\.g|i\.e|vs)\.|(?:[a-z]\.){2,}|(?:jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.)|(?:[a-z]\.){2,}[a-z]?\.?)$/i;

function headingText(line: string): string {
  return line.trim()
    .replace(/^#{1,6}\s*/, "")
    .replace(/^(?:\*\*|\*|__|_)\s*/, "")
    .replace(/\s*(?:\*\*|\*|__|_)$/, "")
    .trim();
}

function unionYears(intervals: Interval[]): number {
  let end = 0;
  let months = 0;
  for (const row of [...intervals].sort((a, b) => a.startMonth - b.startMonth)) {
    months += Math.max(0, row.endMonth - Math.max(end, row.startMonth));
    end = Math.max(end, row.endMonth);
  }
  return months / 12;
}

interface Line { start: number; end: number; text: string }
interface Chunk { start: number; end: number }

function chunksForLine(text: string, line: Line, intervals: Interval[]): Chunk[] {
  const raw = text.slice(line.start, line.end);
  const base = line.start;
  const lineIntervals = intervals.filter((row) => row.charEnd > line.start && row.charStart < line.end);
  const inside = (position: number) => lineIntervals.some((row) => row.charStart <= position && position < row.charEnd);
  const cuts = new Set<number>([0, raw.length]);
  for (const marker of raw.matchAll(sectionMarker)) {
    if (marker.index > 0 && !inside(base + marker.index)) cuts.add(marker.index);
  }
  for (const match of raw.matchAll(sentenceEnd)) {
    const punct = base + match.index;
    const endIndex = match.index + match[0].length;
    if (inside(punct)) continue;
    const rest = raw.slice(endIndex);
    const whitespace = /^\s+/.exec(rest);
    if (!whitespace) continue;
    const next = rest[whitespace[0].length];
    if (!next || !/[\p{Lu}\p{N}("'“‘]/u.test(next)) continue;
    if (abbreviation.test(raw.slice(Math.max(0, match.index - 12), match.index + 1))) continue;
    cuts.add(endIndex);
  }
  for (let index = 0; index < raw.length; index++) {
    const char = raw[index];
    if (inside(base + index)) continue;
    if (char === ";") cuts.add(index + 1);
    if ("•▪◦‣".includes(char)) cuts.add(index);
  }
  const sorted = [...cuts].sort((a, b) => a - b);
  const chunks: Chunk[] = [];
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i] > sorted[i - 1]) chunks.push({ start: base + sorted[i - 1], end: base + sorted[i] });
  }
  return chunks;
}

function localClause(text: string, line: Line, row: Interval, intervals: Interval[]): string {
  const chunks = chunksForLine(text, line, intervals);
  let chunk = chunks.find((entry) => entry.start <= row.charStart && row.charStart < entry.end);
  if (!chunk) chunk = { start: line.start, end: line.end };
  const inChunk = intervals.filter((entry) => entry.charEnd > chunk!.start && entry.charStart < chunk!.end)
    .sort((a, b) => a.charStart - b.charStart);
  if (inChunk.length <= 1) return text.slice(chunk.start, chunk.end).trim();
  const index = inChunk.findIndex((entry) => entry.charStart === row.charStart && entry.charEnd === row.charEnd);
  const position = index >= 0 ? index : inChunk.findIndex((entry) => entry.charStart <= row.charStart && row.charStart < entry.charEnd);
  const previousEnd = position > 0 ? inChunk[position - 1].charEnd : chunk.start;
  const nextStart = position >= 0 && position + 1 < inChunk.length ? inChunk[position + 1].charStart : chunk.end;
  return text.slice(Math.max(chunk.start, previousEnd), Math.min(chunk.end, nextStart)).trim();
}

export function parseTimeline(text: string, date: string, uncertainLayout = false): Timeline {
  const parsed = parseDateRanges(text, date);
  const lines: Line[] = Array.from(text.matchAll(/[^\n]+/g), (m) => ({
    start: m.index, end: m.index + m[0].length, text: m[0].trim(),
  }));
  const timeline: Timeline = { careerYears: 0, internshipYears: 0, confidence: "complete", intervals: [], excludedIntervals: [], diagnostics: [] };
  const usedHeaders = new Set<number>();
  let scope = "";
  let rowIndex = 0;
  for (const [index, line] of lines.entries()) {
    const section = heading.exec(headingText(line.text));
    if (section) scope = section[1].toLowerCase();
    while (rowIndex < parsed.intervals.length && parsed.intervals[rowIndex].charStart < line.end) {
      const row = parsed.intervals[rowIndex++];
      let local = localClause(text, line, row, parsed.intervals);
      usedHeaders.add(index);
      if (!text.slice(line.start, row.charStart).trim().replace(/^[(|:–—-]+$/, "")) {
        const previous = lines[index - 1];
        if (previous && !heading.test(headingText(previous.text)) && !bullet.test(previous.text) && !usedHeaders.has(index - 1)
          && line.start - previous.end <= 2) {
          local = previous.text + " " + local;
          usedHeaders.add(index - 1);
        }
      }
      const previous = lines[index - 1];
      const adjacentRole = previous && !usedHeaders.has(index - 1) && !bullet.test(previous.text) &&
        line.start - previous.end <= 2 && role.test(previous.text) && !certification.test(previous.text);
      const adjacentDegree = previous && !usedHeaders.has(index - 1) && line.start - previous.end <= 2 &&
        /education|academic/.test(scope) && education.test(previous.text) &&
        /^[A-Z][A-Z0-9&. ]{1,23}\s*\|/.test(local);
      if (adjacentRole && institution.test(local) || adjacentDegree) {
        local = previous.text + " " + local;
        usedHeaders.add(index - 1);
      }
      const hired = /\b(?:at|employed by)\b/i.test(local);
      const occupation = role.test(local) || hired || /\b[^|]+\s+at\s+[^|]+/i.test(local) && !education.test(local);
      const certScope = /^(?:certifications?|licenses?)$/.test(scope);
      const eduScope = /^(?:education|academic background)$/.test(scope);
      // Degree and certification titles are excluded even when their wording
      // contains an occupation ("Ph.D. Researcher", "AWS Solutions Architect").
      if (certification.test(local) && !hired || certScope && !hired) {
        timeline.excludedIntervals.push({ ...row, reason: "certification" });
      } else if (nonWork.test(local) && !hired) {
        timeline.excludedIntervals.push({ ...row, reason: "non_work" });
      } else if (!hired && (eduScope || education.test(local) || !occupation && institution.test(local))) {
        timeline.excludedIntervals.push({ ...row, reason: "education" });
      } else {
        timeline.intervals.push({ ...row, kind: intern.test(local) ? "internship" : "work" });
        scope = "experience";
      }
      // Consume continuation lines of wrapped ranges for undated-role detection.
      for (let next = index + 1; next < lines.length && lines[next].start < row.charEnd; next++) usedHeaders.add(next);
    }
  }
  scope = "";
  for (const [index, line] of lines.entries()) {
    const section = heading.exec(headingText(line.text));
    if (section) scope = section[1].toLowerCase();
    if (timeline.intervals.some((interval) => interval.charStart >= line.start && interval.charStart < line.end)) scope = "experience";
    if (section || usedHeaders.has(index) || bullet.test(line.text) || !line.text) continue;
    const hasBullets = lines[index + 1] && bullet.test(lines[index + 1].text);
    const shortHeading = line.text.length <= 110 && !/[.!?]$/.test(line.text);
    if (shortHeading && !certification.test(line.text) && !education.test(line.text) &&
        (work.test(scope) && (hasBullets || role.test(line.text) || line.text.includes("|")) || role.test(line.text) && /\||\bat\b/i.test(line.text))) {
      timeline.diagnostics.push("undated_role");
      break;
    }
  }
  if (parsed.rejected) timeline.diagnostics.push("invalid_date_range");
  if (uncertainLayout) timeline.diagnostics.push("uncertain_document_layout");
  for (const line of lines) {
    if (!careerBreak.test(line.text)) continue;
    const datedBreak = timeline.excludedIntervals.some((interval) =>
      interval.reason === "non_work" && interval.charStart >= line.start && interval.charStart < line.end);
    if (!datedBreak) {
      timeline.diagnostics.push("career_break");
      break;
    }
  }
  timeline.careerYears = unionYears(timeline.intervals.filter(({ kind }) => kind === "work"));
  timeline.internshipYears = unionYears(timeline.intervals.filter(({ kind }) => kind === "internship"));
  timeline.confidence = timeline.diagnostics.some((code) => code !== "invalid_date_range") ? "ambiguous"
    : parsed.rejected || !timeline.intervals.some(({ kind }) => kind === "work") ? "partial" : "complete";
  return timeline;
}
