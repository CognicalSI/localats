import { text } from "../i18n";
import { mobile } from "./mobile-stepper";

const minimumPane = 272;
const minimumHeight = 138;

function splitter(id: string, variable: string, initial: number, fromEnd = false) {
  const bar = document.getElementById(id)!;
  const container = bar.parentElement!;
  let fraction = initial;
  let vertical = true;
  function paint() {
    const size = vertical ? container.clientWidth : container.clientHeight;
    if (!size || mobile.matches) return;
    const min = vertical ? minimumPane : minimumHeight;
    // Leave room for both editors, their handles and the outer padding.
    const other = fromEnd && container.closest('[data-layout="columns"]') ? 2 * min + 30 : min;
    const maximum = Math.max(min, size - other - (fromEnd ? 30 : 10));
    const value = Math.min(maximum, Math.max(min, fraction * size));
    container.style.setProperty(variable, value + "px");
    bar.setAttribute("aria-orientation", vertical ? "vertical" : "horizontal");
    bar.setAttribute("aria-valuemin", String(Math.ceil(min)));
    bar.setAttribute("aria-valuemax", String(Math.floor(maximum)));
    bar.setAttribute("aria-valuenow", String(Math.round(value)));
  }
  const direction = () => (fromEnd ? -1 : 1) * (vertical && document.dir === "rtl" ? -1 : 1);
  function move(delta: number) {
    const size = vertical ? container.clientWidth : container.clientHeight;
    if (!size) return;
    const next = Number(bar.getAttribute("aria-valuenow")) + direction() * delta;
    fraction = Math.max(Number(bar.getAttribute("aria-valuemin")), Math.min(next, Number(bar.getAttribute("aria-valuemax")))) / size;
    paint();
  }
  let start = 0;
  bar.addEventListener("pointerdown", event => {
    if (event.button !== 0) return;
    bar.setPointerCapture(event.pointerId);
    start = vertical ? event.clientX : event.clientY;
  });
  bar.addEventListener("pointermove", event => {
    if (!bar.hasPointerCapture(event.pointerId)) return;
    const coordinate = vertical ? event.clientX : event.clientY;
    move(coordinate - start);
    start = coordinate;
  });
  bar.addEventListener("keydown", event => {
    const backward = vertical ? "ArrowLeft" : "ArrowUp";
    const forward = vertical ? "ArrowRight" : "ArrowDown";
    if (event.key !== backward && event.key !== forward) return;
    event.preventDefault();
    move(event.key === backward ? -20 : 20);
  });
  bar.addEventListener("dblclick", () => { fraction = initial; paint(); });
  new ResizeObserver(paint).observe(container);
  return (isVertical: boolean, value: number) => {
    vertical = isVertical;
    fraction = initial = value;
    paint();
  };
}

export function setupLayout() {
  const workspace = document.querySelector<HTMLElement>(".workbench")!;
  const controls = document.querySelectorAll<HTMLButtonElement>("[data-expand]");
  const layouts = document.querySelectorAll<HTMLButtonElement>("button[data-layout]");
  const editors = splitter("split-editors", "--first", .5);
  const results = splitter("split-report", "--report", .48, true);

  function focusPane(id?: string) {
    workspace.dataset.focus = id ?? "";
    for (const button of controls) {
      const expanded = button.dataset.expand === id;
      button.querySelector("span")!.textContent = text(expanded ? "restore" : "expand");
      button.querySelector("use")!.setAttribute("href", expanded ? "/icons.svg#restore" : "/icons.svg#expand");
    }
  }
  function layout(value: string) {
    focusPane();
    workspace.dataset.layout = value;
    for (const button of layouts) button.setAttribute("aria-pressed", String(button.dataset.layout === value));
    results(true, value === "columns" ? .35 : .48);
    editors(value === "columns", .5);
  }

  for (const button of controls) button.addEventListener("click", () => {
    focusPane(workspace.dataset.focus === button.dataset.expand ? undefined : button.dataset.expand);
  });
  for (const button of layouts) button.addEventListener("click", () => {
    layout(button.dataset.layout!);
    try { localStorage.setItem("localats-layout", button.dataset.layout!); } catch {}
  });
  document.addEventListener("keydown", event => {
    if (event.key === "Escape" && !document.querySelector("dialog[open]")) focusPane();
  });
  mobile.addEventListener("change", () => focusPane());
  let preference = "stacked";
  try { if (localStorage.getItem("localats-layout") === "columns") preference = "columns"; } catch {}
  layout(preference);
  return { restore: () => focusPane() };
}
