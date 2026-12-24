import { writeUp, type Career } from "./career";
import { titleFor } from "./content";
import { hourAt } from "./day";
import { readPalette } from "./palette";
import { poster } from "./poster";
import { Scene, type Mode } from "./scene";
import { Stage } from "./stage";
import { World } from "./world";

/* Mind the Gap: the game on the page-not-found screen. Nothing is stored and nothing is sent. */

const tick = 1 / 120;
const settle = 2.5;
const jumpKeys = new Set(["Space", "ArrowUp", "KeyW"]);

class Game {
  readonly #stage: Stage;
  readonly #scene: Scene;
  readonly #firstYear = new Date().getFullYear();
  readonly #part;
  #world: World;
  #career?: Career;
  #best = 0;
  #last = 0;
  #spare = 0;
  #overAt = 0;
  #top = 0;
  #paper = { width: 0, height: 0 };
  #visible = true;
  /** Seconds the view still has to settle while the run is paused. */
  #settling = 0;

  constructor(private readonly room: HTMLElement) {
    this.#part = <T extends HTMLElement>(name: string) => room.querySelector<T>(`[data-gap-${name}]`)!;
    const palette = readPalette(room);
    this.#stage = new Stage(this.#part<HTMLCanvasElement>("canvas"), palette);
    this.#scene = new Scene(this.#part<HTMLCanvasElement>("sky"), this.#stage.font, palette);
    this.#resize();
    this.#world = this.#newWorld();
    this.#listen();
    this.#part("play").hidden = false;
    requestAnimationFrame(this.#frame);
  }

  #resize() {
    this.#stage.resize();
    this.#top = parseFloat(getComputedStyle(this.room).paddingTop);
    const { offsetWidth, offsetHeight } = this.#part("paper");
    this.#paper = { width: offsetWidth + 72, height: offsetHeight };
  }

  /** The theme changed: print the scene again in its new colours. */
  #repaint() {
    this.#scene.palette = readPalette(this.room);
    this.#stage.paint(this.#scene.palette);
    this.#tint();
    this.#settling = settle;
  }

  #tint() {
    const { floor } = hourAt(this.#world.years, this.#scene.palette);
    this.room.style.setProperty("--hour", `rgb(${floor.map((value) => Math.round(value * 255)).join(" ")})`);
  }

  #newWorld() { return new World(this.#stage.measure, this.#stage.ahead); }

  #state(state: Mode) {
    this.room.dataset.state = state;
    this.#part("intro").inert = state !== "ready";
    this.#part("result").inert = state !== "over";
  }

  #start() {
    if (this.#world.state === "over") { this.#world = this.#newWorld(); this.#stage.reset(); }
    this.#world.start();
    this.#state("running");
    this.#part("title").textContent = titleFor(0);
    this.#part("status").textContent = "";
    this.#part("export-status").hidden = true;
    (document.activeElement as HTMLElement | null)?.blur();
    this.room.scrollIntoView({ block: "nearest" });
  }

  #pause() { if (this.room.dataset.state === "running") { this.#world.release(); this.#state("paused"); this.#settling = settle; } }

  #press() {
    if (this.room.dataset.state === "paused") this.#state("running");
    if (this.room.dataset.state === "running") this.#world.press();
  }

  #listen() {
    const canvas = this.#part("canvas");
    this.#part("play").addEventListener("click", () => this.#start());
    this.#part("again").addEventListener("click", () => this.#start());
    this.#part("save").addEventListener("click", () => void this.#save());
    canvas.addEventListener("pointerdown", (event) => {
      if (event.button) return;
      event.preventDefault();
      if (this.room.dataset.state === "ready") this.#start();
      else this.#press();
    });
    /* Switching theme mid-run must not leave the space bar on the switch. */
    for (const button of document.querySelectorAll<HTMLButtonElement>("[data-theme-toggle]")) {
      button.addEventListener("click", ({ detail }) => { if (detail) button.blur(); });
    }
    for (const type of ["pointerup", "pointercancel"]) addEventListener(type, () => this.#world.release());
    addEventListener("keydown", (event) => {
      const state = this.room.dataset.state;
      if (!this.#visible || state === "over") return;
      if (event.code === "Escape") return this.#pause();
      if (!jumpKeys.has(event.code) || event.metaKey || event.ctrlKey || event.altKey) return;
      /* A focused link or button keeps its own keys. */
      if (event.target instanceof Element && event.target.closest("a, button, input, select, textarea, [popover]")) return;
      if (state === "ready" && event.code !== "Space") return;
      event.preventDefault();
      if (event.repeat) return;
      if (state === "ready") this.#start();
      else this.#press();
    });
    addEventListener("keyup", ({ code }) => { if (jumpKeys.has(code)) this.#world.release(); });
    addEventListener("blur", () => this.#pause());
    document.addEventListener("visibilitychange", () => { if (document.hidden) this.#pause(); });
    const paper = this.#part("paper");
    this.room.addEventListener("pointermove", ({ clientX, clientY, pointerType }) => {
      if (pointerType !== "mouse" || this.room.dataset.state !== "over") return;
      const box = paper.getBoundingClientRect();
      const turn = (value: number) => Math.max(-1, Math.min(1, value)).toFixed(3);
      paper.style.setProperty("--turn-x", turn((clientX - box.x - box.width / 2) / innerWidth * 2));
      paper.style.setProperty("--turn-y", turn((clientY - box.y - box.height / 2) / innerHeight * 2));
    });
    const repaint = () => this.#repaint();
    matchMedia("(prefers-color-scheme: dark)").addEventListener("change", repaint);
    const scheme = document.querySelector('meta[name="color-scheme"]');
    if (scheme) new MutationObserver(repaint).observe(scheme, { attributes: true });
    new IntersectionObserver(([entry]) => { this.#visible = entry.isIntersecting; if (!this.#visible) this.#pause(); }).observe(this.room);
    new ResizeObserver(() => {
      this.#resize();
      this.#settling = settle;
      if (this.#world.state === "ready") this.#world = this.#newWorld();
      else this.#world.ahead = this.#stage.ahead;
    }).observe(canvas);
  }

  #frame = (now: number) => {
    const elapsed = Math.min(.05, (now - this.#last) / 1000);
    this.#last = now;
    const paused = this.room.dataset.state === "paused";
    if ((!paused || this.#settling > 0) && this.#visible) {
      if (paused) this.#settling -= elapsed;
      else this.#spare += elapsed;
      for (; this.#spare >= tick; this.#spare -= tick) this.#world.step(tick);
      for (const event of this.#world.events.splice(0)) {
        this.#stage.react(this.#world, event);
        if (event === "land" || event === "launch") this.#scene.pulse(this.#stage.anchor, event === "land" ? .7 : 1.1);
        if (event === "year") this.#part("title").textContent = titleFor(this.#world.years);
        if (event === "over") this.#overAt = now;
      }
      if (this.#overAt && now - this.#overAt > 250) { this.#overAt = 0; this.#finish(); }
      const stage = this.#stage, world = this.#world;
      stage.draw(world, paused ? 0 : elapsed);
      if (stage.fell !== undefined) { this.#scene.pulse(stage.fell, 1.6); stage.fell = undefined; }
      const room = { width: stage.width, height: stage.height, top: this.#top, shore: stage.shore, paper: this.#paper };
      this.#scene.draw(this.room.dataset.state as Mode, world.years, String(this.#firstYear + world.years), room, world.x * stage.unit, elapsed);
      stage.labels(world);
    }
    requestAnimationFrame(this.#frame);
  };

  #finish() {
    const career = this.#career = writeUp(this.#world, this.#firstYear);
    const { years } = this.#world;
    const best = years > this.#best && this.#best > 0;
    this.#best = Math.max(this.#best, years);
    const fill = (name: string, text: string) => { this.#part(name).textContent = text; };
    const items = (name: string, values: string[]) => this.#part(name).replaceChildren(...values.map((value) =>
      Object.assign(document.createElement("li"), { textContent: value })));
    fill("heading", career.heading);
    fill("soft", career.soft);
    fill("advice", career.advice);
    fill("role", career.title);
    fill("dates", `${career.length}, ${career.dates}`);
    items("lines", career.lines.length ? career.lines : ["Looked for a page that had moved on"]);
    items("skills", career.skills.length ? career.skills : ["Falling, mostly"]);
    fill("gaps", String(career.gaps));
    fill("leaving", career.leaving);
    fill("best", best ? "Your longest career yet" : `Longest career: ${this.#best} ${this.#best === 1 ? "year" : "years"}`);
    this.#part("best").hidden = !this.#best;
    this.#tint();
    this.#state("over");
    this.#resize();
    fill("status", `${career.heading} ${career.soft} ${career.title}, ${career.length}. ${career.advice}`);
    /* Wait out the last panicked presses before a key can start another run. */
    setTimeout(() => {
      if (this.room.dataset.state === "over" && this.#visible && document.activeElement === document.body) {
        this.#part("again").focus({ preventScroll: true });
      }
    }, 700);
  }

  async #save() {
    if (!this.#career) return;
    const save = this.#part<HTMLButtonElement>("save");
    const status = this.#part("export-status");
    save.disabled = true;
    status.hidden = true;
    try {
      const image = await poster(this.#career, this.#stage.font, getComputedStyle(this.#part("role-label")).fontFamily, this.#scene.palette);
      const url = URL.createObjectURL(image);
      Object.assign(document.createElement("a"), { href: url, download: "my-career-mind-the-gap.png" }).click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch {
      status.textContent = "Couldn’t save the résumé image. Try again.";
      status.hidden = false;
    } finally {
      save.disabled = false;
    }
  }
}

const room = document.querySelector<HTMLElement>("[data-gap]");
if (room) {
  /* The type is the terrain, so it has to be measured in the real font. */
  const font = getComputedStyle(room).fontFamily;
  void Promise.allSettled([600, 700].map((weight) => document.fonts.load(`${weight} 32px ${font}`, "Résumé 2026"))).then(() => new Game(room));
}
