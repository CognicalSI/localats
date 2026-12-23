const gap = 8;
const gutter = 12;

/**
 * Attaches a popover below the control that opens it, instead of centering it over the page.
 * Returns a function that opens the popover and places it; the popover also follows declarative
 * popovertarget invokers, aligned to their end edge. A resize closes it rather than leaving it adrift.
 */
export function anchor(panel: HTMLElement, invoker: HTMLElement, align: "start" | "end" = "end") {
  function place() {
    const box = invoker.getBoundingClientRect();
    const width = panel.offsetWidth;
    const left = align === "start" ? box.left : box.right - width;
    panel.style.top = `${box.bottom + gap}px`;
    panel.style.right = "auto";
    panel.style.left = `${Math.min(Math.max(gutter, left), innerWidth - width - gutter)}px`;
  }
  panel.addEventListener("beforetoggle", (event) => {
    const opening = (event as ToggleEvent).newState === "open";
    invoker.toggleAttribute("data-open", opening);
    // A declarative invoker opens the popover before it can be measured, so pin its end edge instead.
    if (opening && align === "end") {
      const box = invoker.getBoundingClientRect();
      panel.style.top = `${box.bottom + gap}px`;
      panel.style.left = "auto";
      panel.style.right = `${Math.max(gutter, innerWidth - box.right)}px`;
    }
  });
  window.addEventListener("resize", () => { if (panel.matches(":popover-open")) panel.hidePopover(); });
  return () => {
    if (!panel.matches(":popover-open")) panel.showPopover();
    place();
  };
}
