import { make } from "./dom";
import { shortcutLabel } from "./shortcuts";

const showDelay = 450;
/** After one tooltip closes, the next appears at once, so scanning a toolbar feels continuous. */
const warmWindow = 600;
const gap = 6;
const gutter = 8;

/**
 * The control's label while only assistive technology can see it: an .sr-only label, or a
 * .collapse-label folded away on narrow screens. Alternatives that are currently hidden are skipped,
 * and a label shown on screen needs no tooltip.
 */
function labelOf(element: HTMLElement) {
  if (element.dataset.tip) return element.dataset.tip;
  const label = [...element.querySelectorAll<HTMLElement>(".sr-only, .collapse-label")]
    .find((item) => item.checkVisibility() && item.offsetWidth <= 1);
  return label?.textContent?.trim() ?? "";
}

/**
 * Shows a name and shortcut for icon buttons marked with data-tip. Their accessible names already
 * come from their labels, so the tooltip is decorative and hidden from assistive technology.
 */
export function setupTooltips() {
  const tip = make("div", "", "tooltip");
  tip.setAttribute("popover", "manual");
  tip.setAttribute("aria-hidden", "true");
  document.body.append(tip);
  let owner: HTMLElement | undefined;
  let timer = 0;
  let hiddenAt = 0;

  function place(element: HTMLElement) {
    const box = element.getBoundingClientRect();
    const width = tip.offsetWidth;
    const height = tip.offsetHeight;
    const below = box.bottom + gap + height <= innerHeight - gutter;
    tip.dataset.side = below ? "below" : "above";
    tip.style.top = `${below ? box.bottom + gap : box.top - gap - height}px`;
    tip.style.left = `${Math.min(Math.max(gutter, box.left + box.width / 2 - width / 2), innerWidth - width - gutter)}px`;
  }

  function show(element: HTMLElement) {
    const label = labelOf(element);
    if (!label || !element.isConnected) return;
    owner = element;
    tip.replaceChildren(make("span", label));
    const keys = shortcutLabel(element.dataset.shortcut);
    if (keys) tip.append(make("kbd", keys));
    if (!tip.matches(":popover-open")) tip.showPopover();
    place(element);
  }

  function hide() {
    clearTimeout(timer);
    owner = undefined;
    if (!tip.matches(":popover-open")) return;
    tip.hidePopover();
    hiddenAt = performance.now();
  }

  const target = (event: Event) => (event.target as Element | null)?.closest?.<HTMLElement>("[data-tip]") ?? undefined;

  document.addEventListener("pointerover", (event) => {
    const element = target(event);
    if (!element || element === owner || event.pointerType !== "mouse") return;
    clearTimeout(timer);
    const warm = tip.matches(":popover-open") || performance.now() - hiddenAt < warmWindow;
    timer = window.setTimeout(() => show(element), warm ? 0 : showDelay);
  });
  document.addEventListener("pointerout", (event) => {
    const element = target(event);
    if (element && !element.contains(event.relatedTarget as Node | null)) hide();
  });
  document.addEventListener("focusin", (event) => {
    const element = target(event);
    if (element?.matches(":focus-visible")) show(element);
  });
  document.addEventListener("focusout", hide);
  document.addEventListener("pointerdown", hide);
  document.addEventListener("keydown", hide);
  document.addEventListener("scroll", hide, true);
  window.addEventListener("resize", hide);
}
