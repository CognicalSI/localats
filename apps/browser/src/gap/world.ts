import {
  buzzwordLines, gapReasons, openingLine, promotedLines, remoteLines, restructuredLines, retirement, secondLine,
  skills, strongLines,
} from "./content";

/* The rules of Mind the Gap, with no drawing in them. One unit is the height of the type; up is positive.
   A line's y is the surface the cursor runs on. */

export type WordKind = "strong" | "buzzword" | "promoted" | "remote" | "restructured";
export interface Word {
  text: string;
  kind: WordKind;
  x: number;
  width: number;
  /** To the start of the next word, so the space after a word belongs to it. */
  span: number;
  /** The stretch the cursor has run over. */
  litFrom: number;
  litTo: number;
  touchedAt?: number;
  fallenAt?: number;
}
export interface Line { text: string; x: number; y: number; width: number; words: Word[]; sinks: boolean; landed: boolean; gap?: Gap }
/** The gap after a line. */
export interface Gap { reason: string; months: number; x: number; width: number; y: number; cleared: boolean }
export interface Skill { text: string; x: number; y: number; width: number; takenAt?: number }
export type Cause = { kind: "gap"; reason: string } | { kind: "buzzword"; word: string } | { kind: "retired" };
export type GameEvent = "jump" | "land" | "launch" | "year" | "over";
export type Measure = (text: string) => number;

export const physics = {
  gravity: 64, jump: 23.3, launch: 31, release: .42, floatGravity: .62, floatFor: 2.4,
  coyote: .09, buffer: .13, grace: .22, startSpeed: 9, topSpeed: 16, yearLength: 45, sink: 1.5,
};
const kinds: Record<string, WordKind> = { "~": "buzzword", "^": "promoted", "&": "remote", "%": "restructured" };

export function setLine(marked: string, x: number, y: number, measure: Measure): Line {
  const tokens = marked.match(/([~^&%])[^~^&%]+\1(?=\s|$)|\S+/g) ?? [];
  let text = "";
  const words = tokens.map((token): Word => {
    const marked = kinds[token[0]] && token.length > 2 && token.at(-1) === token[0];
    const word = marked ? token.slice(1, -1) : token;
    const start = text ? measure(`${text} `) : 0;
    text = text ? `${text} ${word}` : word;
    return { text: word, kind: marked ? kinds[token[0]] : "strong", x: start, width: measure(word), span: 0, litFrom: Infinity, litTo: -Infinity };
  });
  const width = measure(text);
  words.forEach((word, index) => { word.span = (words[index + 1]?.x ?? width) - word.x; });
  return { text, x, y, width, words, sinks: words.some(({ kind }) => kind === "restructured"), landed: false };
}

/** Deals every item once before any comes round again. */
class Deck<T> {
  #left: T[] = [];
  constructor(private readonly items: readonly T[], private readonly random: () => number) {}
  next() {
    if (!this.#left.length) this.#left = [...this.items];
    return this.#left.splice(Math.floor(this.random() * this.#left.length), 1)[0];
  }
}

export class World {
  lines: Line[] = [];
  skills: Skill[] = [];
  events: GameEvent[] = [];
  state: "ready" | "running" | "over" = "ready";
  time = 0;
  x = 0;
  y = 0;
  vy = 0;
  speed = physics.startSpeed;
  grounded = true;
  floating = 0;
  cause?: Cause;
  readonly walked: string[] = [];
  readonly learned: string[] = [];
  gapsCleared = 0;

  #ground?: Line;
  #held = false;
  #launched = false;
  #coyote = 0;
  #buffer = 0;
  #decks;

  /** `ahead` is how far the player can see in front of the cursor; a narrow screen keeps the pace readable. */
  constructor(private readonly measure: Measure, public ahead: number, private readonly random: () => number = Math.random) {
    const deck = <T>(items: readonly T[]) => new Deck(items, random);
    this.#decks = {
      strong: deck(strongLines), buzzword: deck(buzzwordLines), promoted: deck(promotedLines), remote: deck(remoteLines),
      restructured: deck(restructuredLines), reasons: deck(gapReasons), skills: deck(skills),
    };
    const first = setLine(openingLine, 0, 0, measure);
    first.x = Math.min(ahead * .55, 14) - first.width;
    first.landed = true;
    const second = setLine(secondLine, first.x + first.width + 3.4, 0, measure);
    first.gap = { reason: "404", months: 0, x: first.x + first.width, width: 3.4, y: 0, cleared: false };
    this.lines.push(first, second);
    this.#ground = first;
    this.#extend();
  }

  get years() { return Math.min(retirement, Math.floor(this.x / physics.yearLength)); }
  get groundY() { return this.#ground?.y ?? 0; }

  start() { this.state = "running"; }
  press() { this.#held = true; this.#buffer = physics.buffer; }
  release() { this.#held = false; }

  step(dt: number) {
    this.time += dt;
    this.#crumble();
    if (this.state !== "running") return;
    const before = this.years;
    this.speed = this.#speedAt(this.x);
    this.x += this.speed * dt;
    this.floating = Math.max(0, this.floating - dt);
    this.#buffer -= dt;
    this.#coyote -= dt;

    if (this.grounded) this.#run(dt);
    if (this.#buffer > 0 && (this.grounded || this.#coyote > 0)) this.#leap(physics.jump, "jump");
    if (!this.grounded) this.#fall(dt);
    this.#collect();
    for (const { gap } of this.lines) {
      if (gap && !gap.cleared && this.grounded && this.x > gap.x + gap.width) { gap.cleared = true; this.gapsCleared++; }
    }
    if (this.years > before) this.events.push("year");
    if (this.years >= retirement && this.grounded) this.#finish({ kind: "retired" });
    this.#extend();
  }

  wordAt(line: Line, x: number) {
    const at = x - line.x;
    if (at < -.2 || at > line.width + .2) return undefined;
    return line.words.findLast((word) => word.x <= Math.max(0, at));
  }

  #speedAt(x: number) {
    const top = Math.min(physics.topSpeed, Math.max(physics.startSpeed, this.ahead / .95));
    return Math.min(top, physics.startSpeed + Math.max(0, x) / physics.yearLength * .3);
  }

  #run(dt: number) {
    const line = this.#ground!;
    const word = this.wordAt(line, this.x);
    if (!word || word.fallenAt !== undefined) {
      if (word) this.cause = { kind: "buzzword", word: word.text };
      this.grounded = false;
      this.vy = 0;
      this.#coyote = physics.coyote;
      return;
    }
    if (line.sinks) line.y -= physics.sink * dt;
    this.y = line.y;
    this.#touch(line, word);
  }

  #touch(line: Line, word: Word) {
    const at = Math.min(word.width, Math.max(0, this.x - line.x - word.x));
    word.litFrom = Math.min(word.litFrom, at);
    word.litTo = Math.max(word.litTo, at);
    if (word.touchedAt !== undefined) return;
    word.touchedAt = this.time;
    if (word.kind === "remote") this.floating = physics.floatFor;
    if (word.kind === "promoted") { this.#leap(physics.launch, "launch"); this.#launched = true; }
  }

  #leap(speed: number, event: GameEvent) {
    this.vy = speed;
    this.grounded = false;
    this.#launched = false;
    this.#buffer = this.#coyote = 0;
    this.cause = undefined;
    this.events.push(event);
  }

  #fall(dt: number) {
    if (!this.#held && !this.#launched && this.vy > physics.jump * physics.release) this.vy = physics.jump * physics.release;
    const from = this.y;
    this.vy -= physics.gravity * (this.floating > 0 ? physics.floatGravity : 1) * dt;
    this.y += this.vy * dt;
    if (this.vy > 0) return;
    for (const line of this.lines) {
      if (from < line.y - 1e-6 || this.y > line.y) continue;
      const word = this.wordAt(line, this.x);
      if (!word) continue;
      if (word.fallenAt !== undefined) { this.cause = { kind: "buzzword", word: word.text }; continue; }
      this.#land(line, word);
      return;
    }
    /* Name the gap as the cursor drops into it: it is a long way down, and by the bottom it has drifted past. */
    const gap = this.lines.findLast(({ x }) => x <= this.x)?.gap;
    if (gap && this.y < gap.y) this.cause ??= { kind: "gap", reason: gap.reason };
    const near = this.lines.filter(({ x, width }) => this.x > x - 20 && this.x < x + width + 20);
    if (this.y < Math.min(...near.map(({ y }) => y)) - 9) {
      this.#finish(this.cause ?? { kind: "gap", reason: "404" });
    }
  }

  #land(line: Line, word: Word) {
    this.y = line.y;
    this.vy = 0;
    this.grounded = true;
    this.cause = undefined;
    this.#ground = line;
    this.events.push("land");
    if (!line.landed) {
      line.landed = true;
      if (line.words.every(({ kind }) => kind === "strong") && line.text !== secondLine) this.walked.push(line.text);
    }
    this.#touch(line, word);
  }

  #collect() {
    for (const skill of this.skills) {
      if (skill.takenAt !== undefined || Math.abs(skill.x - this.x) > skill.width / 2 + .35) continue;
      if (this.y > skill.y + .8 || this.y + 1.3 < skill.y - .1) continue;
      skill.takenAt = this.time;
      this.learned.push(skill.text);
    }
  }

  #crumble() {
    for (const line of this.lines) for (const word of line.words) {
      if (word.kind === "buzzword" && word.fallenAt === undefined && word.touchedAt !== undefined &&
          this.time - word.touchedAt > physics.grace) word.fallenAt = this.time;
    }
  }

  #finish(cause: Cause) {
    this.cause = cause;
    this.state = "over";
    this.events.push("over");
  }

  #extend() {
    while (this.lines.length > 2 && this.lines[0].x + this.lines[0].width < this.x - 40) this.lines.shift();
    this.skills = this.skills.filter(({ x }) => x > this.x - 40);
    while (this.lines.at(-1)!.x + this.lines.at(-1)!.width < this.x + this.ahead + 30) this.#append();
  }

  #kind(years: number, last: Line): WordKind {
    /* A trick is always followed by a plain line, so there is somewhere to catch your breath. */
    if (last.words.some(({ kind }) => kind !== "strong" && kind !== "buzzword")) return "strong";
    const roll = this.random();
    if (years < .4) return "strong";
    if (years < 1.4) return roll < .6 ? "buzzword" : "strong";
    if (roll < .42) return "buzzword";
    if (roll < .56) return "promoted";
    if (roll < .66 && years > 3) return "remote";
    if (roll < .76 && years > 5) return "restructured";
    return "strong";
  }

  #append() {
    const last = this.lines.at(-1)!;
    const end = last.x + last.width;
    const speed = this.#speedAt(end);
    const years = end / physics.yearLength;
    const ending = last.words.at(-1)!;
    const launched = ending.kind === "promoted";
    const floats = last.words.some(({ kind }) => kind === "remote");

    const rise = launched ? 2 : last.sinks ? -2.4 : (this.random() * 2 - 1) * Math.min(1.7, .5 + years * .2);
    const reach = speed * (physics.jump + Math.sqrt(physics.jump ** 2 - 2 * physics.gravity * rise)) / physics.gravity;
    const width = reach * (.4 + this.random() * Math.min(.28, .12 + years * .015)) * (floats ? 1.2 : 1);
    const line = setLine(this.#decks[this.#kind(years, last)].next(), end + width, last.y + rise, this.measure);
    last.gap = {
      reason: this.#decks.reasons.next(), months: 3 + Math.floor(this.random() * 11), x: end, width,
      y: Math.min(last.y, line.y), cleared: false,
    };
    this.lines.push(line);
    if (this.random() < .5) {
      const text = this.#decks.skills.next();
      const above = Math.max(last.y, line.y) + (launched ? 4.4 : 2.5 + this.random() * .7);
      this.skills.push({ text, x: end + width / 2, y: above, width: this.measure(text) * .62 });
    }
  }
}
