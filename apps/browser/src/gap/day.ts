import type { Palette, Rgb } from "./palette";

/* A career is one long day: the sun crosses the page while the ground passes through three tints under
   one of two suns. The page the game sits on may set its own (--gap-dawn, --gap-early-sun and so on). */

type Floor = "dawn" | "noon" | "dusk";
type Sun = "early-sun" | "late-sun";
const hours: Array<[years: number, floor: Floor, sun: Sun, x: number, lift: number]> = [
  [0, "dawn", "early-sun", .68, .24], [5, "dawn", "early-sun", .7, .52], [8, "noon", "early-sun", .66, .78], [14, "noon", "late-sun", .5, .74],
  [18, "dusk", "late-sun", .38, .5], [25, "dusk", "late-sun", .3, .3], [30, "noon", "early-sun", .42, .5], [40, "dawn", "early-sun", .5, .3],
];

export interface Hour { floor: Rgb; light: Rgb; x: number; lift: number }

export function hourAt(years: number, { rgb }: Palette): Hour {
  const next = Math.max(1, hours.findIndex(([at]) => at >= years));
  const [from, a, b, ax, al] = hours[next - 1], [to, c, d, bx, bl] = hours[next];
  const t = Math.min(1, (years - from) / (to - from));
  const mix = (x: number, y: number) => x + (y - x) * t;
  /* A tint holds, then changes over in its last year by way of plain paper, so no colour between two tints is ever shown. */
  const turn = Math.min(1, Math.max(0, years - (to - 1)));
  const blend = (x: Rgb, y: Rgb) => {
    const shown = turn < .5 ? x : y, fade = x === y ? 0 : 1 - Math.abs(turn * 2 - 1);
    return shown.map((value, index) => value + (rgb.ground[index] - value) * fade) as Rgb;
  };
  return { floor: blend(rgb[a], rgb[c]), light: blend(rgb[b], rgb[d]), x: mix(ax, bx), lift: mix(al, bl) };
}
