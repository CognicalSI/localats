import type { Interval } from "../types.js";

const names = [
  "jan january januar janvier", "feb february februar février févr",
  "mar march märz mars", "apr april avril avr", "may mai", "jun june juni juin",
  "jul july juli juillet", "aug august août", "sep sept september septembre",
  "oct october okt oktober octobre", "nov november novembre", "dec december dez dezember déc décembre",
];
const months = new Map(names.flatMap((names, index) => names.split(" ").map((name) => [name, index] as const)));
const month = [...months.keys()].sort((a, b) => b.length - a.length).join("|");
const year = "[0-9]{4}";
const shortYear = "[’'][0-9]{2}";
const point = `(?:(?:${month})[.,]?[ \\t/]+(?:${shortYear}|${year})|` +
  `[Qq][1-4][ \\t]*[’']?(?:19|20)[0-9]{2}|` +
  `(?:spring|summer|autumn|fall|winter)[ \\t]+[’']?(?:19|20)[0-9]{2}|` +
  `[0-9]{1,2}[./-]${year}|${year}[./-][0-9]{1,2}|` +
  `[0-9]{1,2}/[0-9]{2}|${year})`;
const present = "present|current(?:ly)?|ongoing|now|today|till date|to date|heute|aktuell|présent|aujourd[’']hui";
const space = "[ \\t]*(?:\\r?\\n[ \\t]*)?";
const dateRange = new RegExp(
  `(?<![\\p{L}\\p{N}_./])(?:` +
  `(?<shortStart>(?:19|20)[0-9]{2})[-–—](?<shortEnd>1[3-9]|[2-9][0-9])(?![\\p{L}\\p{N}_./])|` +
  `since[ \\t]+(?<since>${point})|` +
  `(?<start>${point})${space}(?:[-–—−~]|\\b(?:to|until|through|thru|bis)\\b|(?<![\\p{L}\\p{N}_])à(?![\\p{L}\\p{N}_]))${space}(?<end>${point}|${present}|(?<endShort>[0-9]{2}))` +
  `)` +
  `(?![\\p{L}\\p{N}_/]|[.-][0-9])`,
  "giu",
);
const yearOnly = /^[0-9]{4}$/;
const quarter = /^q([1-4])[ \t]*[’']?((?:19|20)[0-9]{2})$/i;
const season = /^(spring|summer|autumn|fall|winter)[ \t]+[’']?((?:19|20)[0-9]{2})$/i;
const numericMonthYear = /^([0-9]{1,2})[./-]([0-9]{2}|[0-9]{4})$/;
const numericYearMonth = /^([0-9]{4})[./-]([0-9]{1,2})$/;
const numericShortMonthYear = /^([0-9]{1,2})\/([0-9]{2})$/;
const seasonMonth: Record<string, number> = { spring: 2, summer: 5, autumn: 8, fall: 8, winter: 11 };

type Precision = "year" | "month" | "quarter" | "season";
interface PointInfo { value: number; precision: Precision; year: number }

export function evaluationMonth(date: string): number {
  if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(date)) throw new RangeError("Expected evaluationDate as YYYY-MM-DD");
  const parsed = new Date(date);
  if (!Number.isFinite(+parsed) || parsed.toISOString().slice(0, 10) !== date || date.startsWith("0000")) {
    throw new RangeError("Invalid evaluationDate");
  }
  return parsed.getUTCFullYear() * 12 + parsed.getUTCMonth();
}

function expandYear(raw: string, evaluation: number): number {
  if (/^[’']/.test(raw)) {
    const yy = Number(raw.slice(1));
    return (yy > Math.floor(evaluation / 12) % 100 ? 1900 : 2000) + yy;
  }
  return Number(raw);
}

function pointInfo(text: string, evaluation: number): PointInfo | null {
  const value = text.trim().toLowerCase().replace(/,+$/, "");
  if (yearOnly.test(value)) {
    const y = Number(value);
    return { value: y * 12, precision: "year", year: y };
  }
  const q = quarter.exec(value);
  if (q) {
    const y = Number(q[2]);
    return { value: y * 12 + (Number(q[1]) - 1) * 3, precision: "quarter", year: y };
  }
  const s = season.exec(value);
  if (s) {
    const y = Number(s[2]);
    return { value: y * 12 + seasonMonth[s[1]], precision: "season", year: y };
  }
  const numeric = numericMonthYear.exec(value);
  if (numeric) {
    const m = Number(numeric[1]);
    if (m < 1 || m > 12) return null;
    const rawYear = numeric[2];
    const y = rawYear.length === 4 ? Number(rawYear) : expandYear(`'${rawYear}`, evaluation);
    return { value: y * 12 + m - 1, precision: "month", year: y };
  }
  const yFirst = numericYearMonth.exec(value);
  if (yFirst) {
    const m = Number(yFirst[2]);
    if (m < 1 || m > 12) return null;
    const y = Number(yFirst[1]);
    return { value: y * 12 + m - 1, precision: "month", year: y };
  }
  const shortNumeric = numericShortMonthYear.exec(value);
  if (shortNumeric) {
    const m = Number(shortNumeric[1]);
    if (m < 1 || m > 12) return null;
    const y = expandYear(`'${shortNumeric[2]}`, evaluation);
    return { value: y * 12 + m - 1, precision: "month", year: y };
  }
  const parts = value.split(/[\s.,/-]+/).filter(Boolean);
  if (parts.length === 2 && /^[a-zà-ÿ]/.test(parts[0]) && months.has(parts[0])) {
    const y = expandYear(parts[1], evaluation);
    if (!Number.isFinite(y)) return null;
    return { value: y * 12 + months.get(parts[0])!, precision: "month", year: y };
  }
  // Accept month names with apostrophe but no space (`Jan'15`).
  const joined = /^([a-zà-ÿ]+)\.?([’'][0-9]{2})$/.exec(value.replace(/\s+/g, ""));
  if (joined && months.has(joined[1])) {
    const y = expandYear(joined[2], evaluation);
    return { value: y * 12 + months.get(joined[1])!, precision: "month", year: y };
  }
  return null;
}

const presentPattern = new RegExp(`^(?:${present})$`, "iu");

export function parseDateRanges(text: string, date: string): { intervals: Interval[]; rejected: number } {
  const evaluation = evaluationMonth(date);
  const intervals: Interval[] = [];
  let rejected = 0;
  const seen = new Set<string>();
  for (const match of text.matchAll(dateRange)) {
    const groups = match.groups ?? {};
    const signature = `${match.index}:${match[0].length}`;
    if (seen.has(signature)) continue;
    seen.add(signature);
    let startInfo: PointInfo | null;
    let endExclusive: number;
    let endPrecision: Precision | null = null;
    let generation: { startYear: number; startPrecision: Precision; endYear: number; endPrecision: Precision } | null = null;
    if (groups.shortStart && groups.shortEnd) {
      const startYear = Number(groups.shortStart);
      const endYear = Math.floor(startYear / 100) * 100 + Number(groups.shortEnd);
      startInfo = { value: startYear * 12, precision: "year", year: startYear };
      endExclusive = (endYear + 1) * 12;
      endPrecision = "year";
      generation = { startYear, startPrecision: "year", endYear, endPrecision: "year" };
    } else {
      const startText = groups.since ?? groups.start;
      const shortEnd = groups.endShort;
      const endText = groups.end;
      startInfo = startText !== undefined ? pointInfo(startText, evaluation) : null;
      const ongoing = groups.since !== undefined || (shortEnd === undefined && (endText === undefined || presentPattern.test(endText)));
      if (ongoing) {
        endExclusive = evaluation + 1;
      } else {
        const endInfo = shortEnd !== undefined
          ? (() => {
              const yy = Number(shortEnd);
              const y = (yy > Math.floor(evaluation / 12) % 100 ? 1900 : 2000) + yy;
              return pointInfo(String(y), evaluation);
            })()
          : pointInfo(endText!, evaluation);
        if (!endInfo) {
          rejected++;
          continue;
        }
        endPrecision = endInfo.precision;
        endExclusive = endInfo.precision === "year" ? (endInfo.year + 1) * 12 : endInfo.value + 1;
        generation = {
          startYear: startInfo?.year ?? -1, startPrecision: startInfo?.precision ?? "month",
          endYear: endInfo.year, endPrecision: endInfo.precision,
        };
      }
    }
    if (!startInfo) {
      rejected++;
      continue;
    }
    if (generation && generation.startPrecision !== "year" && generation.endPrecision === "year" &&
        generation.startYear === generation.endYear) {
      rejected++;
      continue;
    }
    const startMonth = startInfo.value;
    const endMonth = Math.min(endExclusive, evaluation + 1);
    if (!Number.isFinite(startMonth + endMonth) || startMonth < 1970 * 12 || startMonth > evaluation ||
        endMonth <= startMonth || endMonth - startMonth > 600) {
      rejected++;
      continue;
    }
    intervals.push({ quote: match[0], charStart: match.index, charEnd: match.index + match[0].length, startMonth, endMonth });
  }
  return { intervals, rejected };
}
