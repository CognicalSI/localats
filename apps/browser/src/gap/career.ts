import { advice, gapAdvice, titleFor } from "./content";
import type { World } from "./world";

/** A finished run, written up as a résumé. */
export interface Career {
  heading: string;
  soft: string;
  advice: string;
  title: string;
  dates: string;
  years: number;
  lastYear: number;
  length: string;
  lines: string[];
  skills: string[];
  gaps: number;
  leaving: string;
}

const list = 3;

export function writeUp(world: World, firstYear: number): Career {
  const { years, cause, walked, learned } = world;
  const lastYear = firstYear + years;
  const career = {
    years, lastYear,
    title: titleFor(years),
    dates: years ? `${firstYear} to ${lastYear}` : `${firstYear}`,
    length: years ? `${years} ${years === 1 ? "year" : "years"}` : "Under a year",
    lines: walked.slice(-list),
    skills: [...new Set(learned)].slice(-6),
    gaps: world.gapsCleared,
  };
  if (cause?.kind === "retired") return {
    ...career, heading: "Retired.", soft: "Nothing left to jump.", advice: "Forty years, every gap cleared. Full stop.", leaving: "Finished the sentence",
  };
  if (cause?.kind === "buzzword") {
    const word = cause.word[0].toUpperCase() + cause.word.slice(1);
    return { ...career, heading: `“${word}”`, soft: "didn’t hold.", advice: advice[cause.word], leaving: `Stood on “${cause.word}”` };
  }
  return {
    ...career, heading: "Mind the gap.", soft: "It happens.", advice: gapAdvice,
    leaving: cause && cause.reason !== "404" ? cause.reason : "Page not found",
  };
}
