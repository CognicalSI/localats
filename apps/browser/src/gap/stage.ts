import type { Palette } from "./palette";
import { type GameEvent, type Line, type Skill, type Word, type World } from "./world";

/* Draws the world. The type is the terrain: letters dip under the cursor, light up once it has run over them, and
   buzzwords come apart a letter at a time. It is drawn clear, over the sky. */

const tall = /[A-Z0-9bdfhklt“”&]/;
const caps = .73, xHeight = .56;

interface Letter { char: string; x: number; y: number; vx: number; vy: number; turn: number; spin: number; /** Where on the ground it will come to lie, in units under the shore. */ bed: number; lying?: number }

const inks = ({ css }: Palette) => ({
  ink: css.ink, dim: css.body, faint: css.body, green: css["green-text"], dot: css.green, greenWash: css["green-wash"], cursor: css.brand,
  red: css.red, squiggle: css.red, promoted: css.brand, amber: css.amber, sky: css.brand, spray: css.brand,
});

export class Stage {
  unit = 30;
  width = 0;
  height = 0;
  readonly font: string;
  /* Measured apart, because words are measured while others are being drawn. */
  readonly #ruler = document.createElement("canvas").getContext("2d")!;
  colour!: ReturnType<typeof inks>;
  readonly #context: CanvasRenderingContext2D;
  readonly #calm = matchMedia("(prefers-reduced-motion: reduce)");
  readonly #touch = matchMedia("(hover: none)");
  readonly #widths = new Map<string, number>();
  #scale = 1;
  #cameraY = 0;
  #foot = caps;
  #squash = 0;
  #squashSpeed = 0;
  #lean = 0;
  #ripple = { x: 0, at: -9 };
  #letters = new Map<Word, Letter[]>();
  #drops: Array<{ x: number; y: number; vx: number; vy: number }> = [];
  /** Set when the cursor goes under, in screen units, for the ground to answer. */
  fell?: number;
  #trail: Array<{ x: number; y: number }> = [];

  constructor(private readonly canvas: HTMLCanvasElement, palette: Palette) {
    this.paint(palette);
    this.#context = canvas.getContext("2d")!;
    this.font = getComputedStyle(canvas).fontFamily;
  }

  paint(palette: Palette) { this.colour = inks(palette); }

  /** How far the player can see ahead of the cursor, in units. */
  get ahead() { return (this.width - this.anchor) / this.unit; }
  get anchor() { return this.width * (this.width < 640 ? .17 : .24); }
  get #floor() { return this.height * .74; }
  /** The ground under the words. */
  get shore() { return this.height * .74 + this.unit * 2.4; }

  measure = (text: string) => {
    const known = this.#widths.get(text);
    if (known !== undefined) return known;
    this.#ruler.font = `600 100px ${this.font}`;
    const width = this.#ruler.measureText(text).width / 100;
    this.#widths.set(text, width);
    return width;
  };

  resize() {
    const { clientWidth, clientHeight } = this.canvas;
    this.#scale = Math.min(2, devicePixelRatio || 1);
    this.width = clientWidth;
    this.height = clientHeight;
    this.unit = clientWidth < 640 ? 21 : clientWidth < 1000 ? 26 : 32;
    this.canvas.width = Math.round(clientWidth * this.#scale);
    this.canvas.height = Math.round(clientHeight * this.#scale);
  }

  reset() {
    this.#cameraY = 0;
    this.#foot = caps;
    this.#squash = this.#squashSpeed = this.#lean = 0;
    this.#trail = [];
    this.#letters.clear();
    this.#ripple.at = -9;
    this.#drops = [];
    this.fell = undefined;
    this.#under = false;
  }

  /** The cursor's physical reactions to what just happened. */
  react(world: World, event: GameEvent) {
    if (event === "land") { this.#squashSpeed = -7; this.#ripple = { x: world.x, at: world.time }; }
    if (event === "jump") this.#squashSpeed = 6;
    if (event === "launch") { this.#squashSpeed = 11; this.#ripple = { x: world.x, at: world.time }; }
  }

  draw(world: World, dt: number) {
    const c = this.#context;
    const { unit, width, height } = this;
    this.#settle(world, dt);
    c.setTransform(this.#scale, 0, 0, this.#scale, 0, 0);
    c.clearRect(0, 0, width, height);

    const toX = (x: number) => this.anchor + (x - world.x) * unit;
    const toY = (y: number) => this.#floor - (y - this.#cameraY) * unit;
    c.textBaseline = "alphabetic";
    for (const line of world.lines) {
      if (toX(line.x) > width || toX(line.x + line.width) < -unit * 6) continue;
      this.#line(world, line, toX, toY, dt);
    }
    c.textAlign = "left";
    for (const skill of world.skills) this.#skill(world, skill, toX, toY);
    if (!this.#under) this.#cursor(world, toX, toY);
    this.#ground(world, toX, toY, dt);
  }

  /** What each gap was for. Drawn over the ground. */
  labels(world: World) {
    const c = this.#context;
    const { unit, width } = this;
    const toX = (x: number) => this.anchor + (x - world.x) * unit;
    const toY = (y: number) => this.#floor - (y - this.#cameraY) * unit;
    for (const { gap } of world.lines) if (gap) {
      const x = toX(gap.x + gap.width / 2);
      if (x < -200 || x > width + 200) continue;
      c.textAlign = "center";
      c.fillStyle = gap.cleared ? this.colour.green : this.colour.ink;
      c.font = `600 ${unit * .44}px ${this.font}`;
      c.fillText(gap.reason, x, toY(gap.y - 1.75));
      if (!gap.cleared) c.fillStyle = gap.months ? this.colour.faint : this.colour.ink;
      c.fillText(gap.cleared ? "Cleared" : gap.months ? `${gap.months} months` : this.#touch.matches ? "Tap to jump" : "Space to jump", x, toY(gap.y - 2.35));
    }
    c.textAlign = "left";
  }

  #under = false;
  /** The cursor meets the ground: it goes under, and the dots jump. */
  #ground(world: World, toX: (x: number) => number, toY: (y: number) => number, dt: number) {
    if (!this.#under && world.state !== "ready" && !world.grounded && world.vy < 0 && toY(world.y) > this.shore) {
      this.#under = true;
      this.fell = toX(world.x);
      if (!this.#calm.matches) this.#drops = Array.from({ length: 26 }, (_, index) => ({
        x: this.fell!, y: this.shore, vx: (index / 25 - .5) * 260 + Math.random() * 40, vy: -180 - Math.random() * 360 * (1 - Math.abs(index / 25 - .5)),
      }));
    }
    const c = this.#context;
    c.fillStyle = this.colour.spray;
    for (const drop of this.#drops) {
      drop.vy += 1150 * dt;
      drop.x += drop.vx * dt;
      drop.y += drop.vy * dt;
      if (drop.y > this.shore + 8) continue;
      c.beginPath();
      c.arc(drop.x, drop.y, this.unit * .07, 0, 7);
      c.fill();
    }
  }

  #settle(world: World, dt: number) {
    const target = world.state === "over" ? this.#cameraY : world.grounded ? world.y : Math.max(world.groundY - 1, Math.min(world.y, world.groundY + 1.5));
    this.#cameraY += (target - this.#cameraY) * Math.min(1, dt * 4.5);
    this.#squashSpeed += (-this.#squash * 420 - this.#squashSpeed * 22) * dt;
    this.#squash += this.#squashSpeed * dt;
    const lean = world.state !== "running" ? 0 : world.grounded ? .1 : Math.max(-.12, Math.min(.3, -world.vy * .012));
    this.#lean += (lean - this.#lean) * Math.min(1, dt * 14);

    /* The cursor rides the tops of the letters, so a word's shape is felt on the way over it. */
    let foot = caps;
    const line = world.grounded && world.lines.find((item) => Math.abs(item.y - world.y) < .01 && world.wordAt(item, world.x));
    if (line) {
      const word = world.wordAt(line, world.x)!;
      const at = world.x - line.x - word.x;
      let index = 0;
      while (index < word.text.length && this.measure(word.text.slice(0, index + 1)) < at) index++;
      foot = tall.test(word.text[index] ?? "") ? caps : xHeight;
    }
    this.#foot += (foot - this.#foot) * Math.min(1, dt * 22);
  }

  #line(world: World, line: Line, toX: (x: number) => number, toY: (y: number) => number, dt: number) {
    const c = this.#context;
    const { unit } = this;
    const base = toY(line.y - caps);
    c.font = `600 ${unit}px ${this.font}`;
    for (const word of line.words) {
      const left = toX(line.x + word.x);
      if (left > this.width) return;
      if (word.fallenAt !== undefined) { this.#crumble(line, word, toX, toY, dt); continue; }

      const loose = word.touchedAt !== undefined && word.kind === "buzzword";
      const lit = word.litTo > word.litFrom || word.touchedAt !== undefined;
      const tint = word.kind === "buzzword" ? this.colour.red : word.kind === "promoted" ? this.colour.promoted
        : word.kind === "remote" ? this.colour.sky : word.kind === "restructured" ? this.colour.amber : undefined;
      if (lit && word.kind === "strong") {
        c.fillStyle = this.colour.greenWash;
        const from = left + (word.litFrom < .3 ? 0 : word.litFrom) * unit;
        const next = line.words[line.words.indexOf(word) + 1];
        const joined = next?.kind === "strong" && next.litFrom < .3;
        const to = left + (joined ? word.span : word.litTo) * unit;
        /* Whole pixels, so neighbouring words meet without a seam. */
        c.fillRect(Math.round(from), base - unit * .8, Math.round(to) - Math.round(from), unit * 1.06);
        c.fillStyle = this.colour.dot;
        c.fillRect(Math.round(from), base + unit * .2, Math.round(to) - Math.round(from), Math.max(1.5, unit * .06));
      }
      if (word.kind === "buzzword") this.#squiggle(left, base + unit * .2, word.width * unit);

      let x = left;
      const near = Math.abs(world.x - line.x - word.x - word.width / 2) < word.width / 2 + 3;
      const pieces = near || loose ? [...word.text] : [word.text];
      let sofar = "";
      for (const piece of pieces) {
        const at = line.x + word.x + this.measure(sofar);
        x = toX(at);
        const middle = at + this.measure(piece) / 2;
        let drop = 0;
        if (near && !this.#calm.matches) {
          const distance = middle - world.x;
          if (world.grounded && Math.abs(world.y - line.y) < .01) drop += .1 * Math.exp(-((distance / .55) ** 2));
          const age = world.time - this.#ripple.at;
          if (age < .7 && Math.abs(line.y - world.groundY) < .01) {
            const from = Math.abs(middle - this.#ripple.x);
            drop += .16 * Math.exp(-age * 6) * Math.cos(from * 2.2 - age * 22) * Math.exp(-from * .35);
          }
        }
        if (loose) drop += Math.sin(world.time * 90 + middle * 7) * .035;
        const passed = pieces.length > 1 ? middle - line.x - word.x < word.litTo && middle - line.x - word.x > word.litFrom : lit;
        c.fillStyle = tint ?? (passed ? this.colour.ink : this.colour.dim);
        c.fillText(piece, x, base + drop * unit);
        sofar += piece;
      }
      if (word.kind === "promoted") this.#arrow(left + (word.width + .42) * unit, base - unit * .3, -1, tint!);
      if (word.kind === "restructured") this.#arrow(left + word.width / 2 * unit, base + unit * .72, 1, tint!);
    }
  }

  /** The red squiggle a spell checker leaves: everyone already knows what it means. */
  #squiggle(x: number, y: number, width: number) {
    const c = this.#context;
    const step = this.unit * .16;
    c.beginPath();
    for (let at = 0, i = 0; at <= width; at += step, i++) c[i ? "lineTo" : "moveTo"](x + at, y + (i % 2 ? -1 : 1) * step * .42);
    c.strokeStyle = this.colour.squiggle;
    c.lineWidth = Math.max(1.5, this.unit * .085);
    c.lineJoin = "round";
    c.stroke();
  }

  #arrow(x: number, y: number, way: 1 | -1, tint: string) {
    const c = this.#context;
    const size = this.unit * .3;
    c.beginPath();
    c.moveTo(x, y - way * size);
    c.lineTo(x, y + way * size);
    c.moveTo(x - size * .62, y + way * size * .38);
    c.lineTo(x, y + way * size);
    c.lineTo(x + size * .62, y + way * size * .38);
    c.strokeStyle = tint;
    c.lineWidth = this.unit * .1;
    c.lineCap = c.lineJoin = "round";
    c.stroke();
  }

  #crumble(line: Line, word: Word, toX: (x: number) => number, toY: (y: number) => number, dt: number) {
    const c = this.#context;
    let letters = this.#letters.get(word);
    if (!letters) {
      letters = [...word.text].map((char, index) => ({
        char, x: line.x + word.x + this.measure(word.text.slice(0, index)), y: line.y - caps, vx: Math.random() * 3 - 1,
        vy: 1 + Math.random() * 4 - index * .35, turn: 0, spin: Math.random() * 9 - 4.5, bed: Math.random() * 1.1 - .3,
      }));
      this.#letters.set(word, letters);
    }
    c.fillStyle = this.colour.red;
    for (const letter of letters) {
      /* Dead buzzwords stay where they fall, and the run goes on past them. */
      const bed = this.shore + letter.bed * this.unit;
      if (letter.lying === undefined) {
        letter.vy -= 38 * dt;
        letter.x += letter.vx * dt;
        letter.y += letter.vy * dt;
        letter.turn += letter.spin * dt;
        if (toY(letter.y) >= bed) letter.lying = 0;
      } else letter.lying = Math.min(1, letter.lying + dt * 2);
      const y = letter.lying === undefined ? toY(letter.y) : bed;
      const half = this.measure(letter.char) / 2;
      c.globalAlpha = 1 - (letter.lying ?? 0) * .4;
      c.save();
      c.translate(toX(letter.x + half), y - this.unit * .3);
      c.rotate(letter.turn);
      c.fillText(letter.char, -half * this.unit, this.unit * .3);
      c.restore();
      c.globalAlpha = 1;
    }
  }

  #skill(world: World, skill: Skill, toX: (x: number) => number, toY: (y: number) => number) {
    const c = this.#context;
    const { unit } = this;
    const taken = skill.takenAt === undefined ? 0 : (world.time - skill.takenAt) / .6;
    const x = toX(skill.x - skill.width / 2);
    if (taken >= 1 || x > this.width || x < -unit * 10) return;
    const float = this.#calm.matches ? 0 : Math.sin(world.time * 2.4 + skill.x) * .1;
    const y = toY(skill.y + float + taken * 1.4);
    c.globalAlpha = 1 - taken;
    c.fillStyle = this.colour.dot;
    c.beginPath();
    c.arc(x - unit * .32, y - unit * .2, unit * .13, 0, 7);
    c.fill();
    c.fillStyle = this.colour.ink;
    c.font = `600 ${unit * .62}px ${this.font}`;
    c.fillText(taken ? `+ ${skill.text}` : skill.text, x, y);
    c.globalAlpha = 1;
  }

  #cursor(world: World, toX: (x: number) => number, toY: (y: number) => number) {
    const c = this.#context;
    const { unit } = this;
    const x = toX(world.x);
    const y = toY(world.y - (world.grounded ? caps - this.#foot : 0));

    if (world.state === "running" && !this.#calm.matches) {
      this.#trail.push({ x: world.x, y: world.y });
      if (this.#trail.length > 14) this.#trail.shift();
      if (!world.grounded) this.#trail.forEach((ghost, index) => {
        c.globalAlpha = index / this.#trail.length * .16;
        c.fillStyle = world.floating > 0 ? this.colour.sky : this.colour.cursor;
        c.fillRect(toX(ghost.x) - unit * .09, toY(ghost.y) - unit * 1.2, unit * .18, unit * 1.2);
      });
      c.globalAlpha = 1;
    }
    /* A career that reaches the end closes with a full stop. */
    const finished = world.cause?.kind === "retired";
    if (world.state === "ready" && !this.#calm.matches && world.time % 1.1 > .62) return;
    const stretch = Math.max(.5, Math.min(1.5, 1 + this.#squash));
    const tallness = finished ? .3 : 1.32 * stretch, thickness = finished ? .3 : .2 / Math.sqrt(stretch);
    c.save();
    c.translate(x, y);
    c.rotate(this.#lean);
    c.fillStyle = world.floating > 0 ? this.colour.sky : this.colour.cursor;
    c.beginPath();
    c.roundRect(-thickness * unit / 2, -tallness * unit, thickness * unit, tallness * unit, thickness * unit / 2);
    c.fill();
    c.restore();
  }
}
