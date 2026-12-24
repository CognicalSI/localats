/* The game is printed in the colours of the page around it. They are read from its custom properties, so the scene
   follows the theme like everything else. */

export type Rgb = [number, number, number];
const names = ["ground", "sheet", "ink", "muted", "green", "green-text", "green-wash", "red", "amber", "brand", "dawn", "noon", "dusk", "early-sun", "late-sun", "body"] as const;
export type Name = (typeof names)[number];
export interface Palette { css: Record<Name, string>; rgb: Record<Name, Rgb>; key: string }

export function readPalette(room: HTMLElement): Palette {
  const probe = room.appendChild(document.createElement("i"));
  const c = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d", { willReadFrequently: true })!;
  const css = {} as Palette["css"], rgb = {} as Palette["rgb"];
  for (const name of names) {
    probe.style.color = `var(--gap-${name})`;
    css[name] = getComputedStyle(probe).color;
    c.fillStyle = css[name];
    c.fillRect(0, 0, 1, 1);
    rgb[name] = [...c.getImageData(0, 0, 1, 1).data].slice(0, 3).map((value) => value / 255) as Rgb;
  }
  probe.remove();
  return { css, rgb, key: names.map((name) => css[name]).join() };
}
