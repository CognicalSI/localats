import { describe, expect, it } from "vitest";
import { advice, buzzwordLines, retirement } from "../src/gap/content";
import { physics, setLine, World } from "../src/gap/world";

const measure = (text: string) => text.length * .55;
const step = 1 / 120;
function seeded(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let value = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 2 ** 32;
  };
}

/** How long to hold a jump taken now: the hold that lands with the most safe ground ahead. */
function bestHold(world: World) {
  let best = { hold: .4, room: -1 };
  for (const hold of [.4, .3, .2, .12, .06, .02]) {
    let { x, y } = world, vy = physics.jump, floating = world.floating;
    for (let t = 0; t < 2; t += step) {
      if (t > hold) vy = Math.min(vy, physics.jump * physics.release);
      const from = y;
      vy -= physics.gravity * (floating > 0 ? physics.floatGravity : 1) * step;
      floating -= step;
      y += vy * step;
      x += world.speed * step;
      const line = vy < 0 ? world.lines.find((item) => from >= item.y && y <= item.y && world.wordAt(item, x)) : undefined;
      if (!line) continue;
      const word = world.wordAt(line, x)!;
      const hazard = line.words.find((item) => item.kind === "buzzword" && line.x + item.x + item.span > x);
      const room = word.kind === "buzzword" ? 0 : (hazard ? line.x + hazard.x : line.x + line.width) - x;
      if (room > best.room) best = { hold, room };
      break;
    }
  }
  return best.hold;
}

function play(seed: number, ahead: number) {
  const world = new World(measure, ahead, seeded(seed));
  world.start();
  let releaseAt = 0;
  for (let i = 0; i < 400 / step && world.state === "running"; i++) {
    if (world.time >= releaseAt) world.release();
    if (world.grounded) {
      const soon = world.x + world.speed * .05;
      const line = world.lines.find((item) => world.wordAt(item, world.x) && Math.abs(item.y - world.y) < .01);
      const next = line && world.wordAt(line, soon);
      if (!next || next.kind === "buzzword") {
        const hold = bestHold(world);
        world.press();
        releaseAt = world.time + hold;
      }
    }
    world.step(step);
  }
  return world;
}

describe("Mind the Gap", () => {
  it.each([["wide", 30], ["narrow", 13]])("can finish each seeded course on a %s screen", (_, ahead) => {
    for (let seed = 1; seed <= 40; seed++) {
      const world = play(seed, ahead);
      expect({ seed, ahead, cause: world.cause, years: world.years }).toEqual({ seed, ahead, cause: { kind: "retired" }, years: retirement });
    }
  }, 30_000);

  it("drops a cursor that never jumps into the 404", () => {
    const world = new World(measure, 30, seeded(1));
    world.start();
    for (let i = 0; i < 1200; i++) world.step(step);
    expect(world.state).toBe("over");
    expect(world.cause).toEqual({ kind: "gap", reason: "404" });
  });

  it("holds on a strong word and gives way under a buzzword", () => {
    const world = new World(measure, 30, seeded(1));
    world.lines = [Object.assign(world.lines[0], setLine("Drove cross-team ~synergy~ in 5 offices", -1, 0, measure))];
    world.start();
    for (let i = 0; i < 600 && world.state === "running"; i++) world.step(step);
    expect(world.cause).toEqual({ kind: "buzzword", word: "synergy" });
  });

  it("explains every buzzword and gives room to run up and land", () => {
    for (const marked of buzzwordLines) {
      const { words, width } = setLine(marked, 0, 0, measure);
      const buzzword = words.find(({ kind }) => kind === "buzzword")!;
      expect(advice, marked).toHaveProperty([buzzword.text]);
      expect(buzzword.x, marked).toBeGreaterThan(4);
      expect(width - buzzword.x - buzzword.span, marked).toBeGreaterThan(4);
    }
  });
});
