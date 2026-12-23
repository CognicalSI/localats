/** On narrow screens the footer links fold into a bottom sheet; following a link or widening the window closes it. */
export function setupFooterMenu() {
  const menu = document.querySelector<HTMLElement>("#footer-menu")!;
  const close = () => { if (menu.matches(":popover-open")) menu.hidePopover(); };
  menu.addEventListener("click", (event) => { if ((event.target as Element).closest("a")) close(); });
  matchMedia("(min-width: 960px)").addEventListener("change", close);
}
