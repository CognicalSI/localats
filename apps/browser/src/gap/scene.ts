import { hourAt } from "./day";
import type { Palette } from "./palette";
import { Sky } from "./sky";

/* Composes the view. Three pictures share one horizon: 404 with the sun for its zero, the year of the run, and the
   year standing open with a résumé in the gap. */

export type Mode = "ready" | "running" | "paused" | "over";
const narrow = 760;
const caps = .727;

export interface Numerals { text: string; before: string; roll: number; intro: number; split: number; gap: number; ink: string }

/** Draws what stands on the horizon and returns the height of its capitals. */
export function numerals(c: CanvasRenderingContext2D, font: string, width: number, horizon: number, top: number, state: Numerals) {
  const small = width < narrow;
  const advance = .635;
  const tall = (horizon - top) / caps;
  const closed = Math.min(tall, width * (small ? .37 : .33));
  const open = small ? closed : Math.min(tall, (width - state.gap - 48) / (4 * advance));
  const size = closed + (open - closed) * state.split;
  const cap = size * caps;
  const spread = small ? 0 : state.gap / 2 * state.split;
  c.save();
  c.beginPath();
  c.rect(0, 0, width, horizon);
  c.clip();
  c.font = `700 ${size}px ${font}`;
  c.textAlign = "center";
  /* A watermark during the run, then set in full ink like a headline. */
  const strength = .075 + state.split * .925;
  c.fillStyle = state.ink;
  c.globalAlpha = (1 - state.intro) * strength;
  if (state.intro < 1) [...state.text].forEach((char, index) => {
    const side = index < 2 ? -1 : 1;
    const x = width / 2 + (index - 1.5) * advance * size + side * spread;
    const changing = char !== state.before[index] && state.roll < 1;
    /* The old digit sets behind the horizon, then the new one rises over it. */
    const sunk = !changing ? 0 : state.roll < .4 ? (state.roll / .4) ** 2 : (1 - (state.roll - .4) / .6) ** 3;
    c.fillText(changing && state.roll < .4 ? state.before[index] : char, x, horizon + sunk * cap * 1.05);
  });
  if (state.intro > 0) {
    const big = Math.min(tall, width * (small ? .45 : .4));
    c.font = `700 ${big}px ${font}`;
    c.globalAlpha = state.intro;
    for (const side of [-1, 1]) c.fillText("4", width / 2 + side * big * .7, horizon + (1 - state.intro) * big * caps);
    c.restore();
    return { cap, zero: big * caps };
  }
  c.restore();
  return { cap, zero: cap };
}

export class Scene {
  readonly sky: Sky;
  readonly #far = document.createElement("canvas");
  readonly #calm = matchMedia("(prefers-reduced-motion: reduce)");
  #time = 0;
  #intro = 1;
  #split = 0;
  #years = 0;
  #horizon = 0;
  #sun?: { x: number; y: number; radius: number };
  #year = { now: "", before: "", at: -9 };
  #pulse = { x: 0, at: -9, force: 0 };
  #drift = 0;
  #slow = 0;

  constructor(canvas: HTMLCanvasElement, private readonly font: string, public palette: Palette) { this.sky = new Sky(canvas); }

  /** Something came down at `x` on the screen. */
  pulse(x: number, force: number) { this.#pulse = { x: x + this.#drift, at: this.#time, force }; }

  draw(mode: Mode, years: number, year: string, room: { width: number; height: number; top: number; shore: number; paper: { width: number; height: number } }, drift: number, dt: number) {
    const { width, height, top } = room;
    const small = width < narrow;
    this.#pace(dt);
    this.#drift = drift;
    this.#time += dt * (this.#calm.matches ? .15 : 1);
    const ease = (from: number, to: number, rate: number) => from + (to - from) * (1 - Math.exp(-dt * rate));
    this.#intro = ease(this.#intro, mode === "ready" ? 1 : 0, 5);
    if (this.#intro < .004) this.#intro = 0;
    this.#split = ease(this.#split, mode === "over" ? 1 : 0, 3.4);
    if (this.#split < .002 || this.#split > .998) this.#split = Math.round(this.#split);
    this.#years = ease(this.#years, years, 2.5);
    const horizon = mode === "over" && small ? top + Math.min(150, width * .32) : height * .57;
    this.#horizon = this.#horizon ? ease(this.#horizon, horizon, 5) : horizon;
    if (year !== this.#year.now) this.#year = { now: year, before: this.#year.now || year, at: this.#time };

    const scale = Math.min(1.5, devicePixelRatio || 1);
    const w = Math.round(width * scale), h = Math.round(height * scale);
    const roll = Math.min(1, (this.#time - this.#year.at) / (this.#calm.matches ? .01 : .9));
    const state = { text: year, before: this.#year.before, roll, intro: this.#intro, split: this.#split, gap: room.paper.width, ink: this.palette.css.ink };
    const key = [w, h, this.#horizon.toFixed(1), top, ...Object.values(state).map((v) => typeof v === "number" ? v.toFixed(3) : v)].join();
    if (key !== this.#key) {
      this.#key = key;
      if (this.#far.width !== w || this.#far.height !== h) { this.#far.width = w; this.#far.height = h; }
      const c = this.#far.getContext("2d")!;
      c.setTransform(scale, 0, 0, scale, 0, 0);
      c.clearRect(0, 0, width, height);
      this.#caps = numerals(c, this.font, width, this.#horizon, top + (small ? 16 : 28), state);
    }

    const hour = hourAt(this.#years, this.palette);
    const target = mode === "ready" ? { x: width / 2, y: horizon - this.#caps.zero / 2, radius: this.#caps.zero * .43 }
      : mode === "over" ? { x: width / 2, y: small ? horizon - width * .02 : Math.max(top + 14 + room.paper.width * .46, height * .65 - room.paper.height + room.paper.width * .1), radius: small ? width * .1 : room.paper.width * .46 }
      : { x: width * hour.x, y: horizon - (horizon - top) * hour.lift, radius: Math.min(width, height) * .055 };
    const sun = this.#sun ??= { ...target };
    sun.x = ease(sun.x, target.x, 2.6);
    sun.y = ease(sun.y, target.y, 2.6);
    sun.radius = ease(sun.radius, target.radius, 2.6);
    this.sky.draw({
      hour, palette: this.palette, width, height, horizon: this.#horizon, shore: room.shore, sun, time: this.#time, drift,
      calm: Math.max(this.#split, this.#intro),
      pulse: { x: this.#pulse.x - drift, age: this.#time - this.#pulse.at, force: this.#pulse.force },
    }, this.#far, key);
  }
  #key = "";
  #caps = { cap: 0, zero: 0 };

  /** Gives up sharpness in the sky before it gives up frames. */
  #pace(dt: number) {
    this.#slow = dt > .024 ? this.#slow + 1 : Math.max(0, this.#slow - .5);
    if (this.#slow > 40 && this.sky.scale > .5) { this.sky.scale = Math.max(.5, this.sky.scale * .7); this.#slow = 0; }
  }
}

/** One still frame of a finished run, for the saved picture. */
export function still(canvas: HTMLCanvasElement, font: string, size: { width: number; height: number; horizon: number; top: number; gap: number; sun: number }, years: number, year: string, palette: Palette) {
  const { width, height, horizon, top, gap } = size;
  const far = Object.assign(document.createElement("canvas"), { width, height });
  numerals(far.getContext("2d")!, font, width, horizon, top, { text: year, before: year, roll: 1, intro: 0, split: 1, gap, ink: palette.css.ink });
  const sky = new Sky(canvas);
  sky.scale = 1;
  sky.draw({
    hour: hourAt(years, palette), palette, width, height, horizon, shore: height, sun: { x: width / 2, y: size.sun, radius: gap * .46 }, calm: 1, time: 12, drift: 0,
    pulse: { x: 0, age: 9, force: 0 },
  }, far, "still");
}
