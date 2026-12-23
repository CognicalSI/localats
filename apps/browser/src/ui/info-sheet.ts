import { text } from "../i18n";
import { supportLightDismiss } from "./evidence-viewer";
import { routeDialog } from "./hash-dialog";

const sections = ["model", "privacy", "faq", "shortcuts", "notices"] as const;
type Section = (typeof sections)[number];

/**
 * Model, privacy, FAQ, shortcuts and notices in a panel that slides over the report.
 * Each page has its own address (#privacy and so on), so links can point at it and Back closes it.
 */
export function setupInfoSheet() {
  const sheet = document.querySelector<HTMLDialogElement>("#info")!;
  const body = sheet.querySelector<HTMLElement>(".sheet-body")!;
  const tabs = [...sheet.querySelectorAll<HTMLAnchorElement>("[data-section]")];
  const pages = [...sheet.querySelectorAll<HTMLElement>("[data-panel]")];
  const readiness = sheet.querySelector<HTMLElement>("#offline-mirror")!;
  supportLightDismiss(sheet);

  function show(section: Section) {
    for (const page of pages) page.hidden = page.dataset.panel !== section;
    for (const tab of tabs) {
      if (tab.dataset.section === section) tab.setAttribute("aria-current", "page");
      else tab.removeAttribute("aria-current");
    }
    sheet.setAttribute("aria-labelledby", `${section}-heading`);
    const offline = document.querySelector("#offline-status");
    readiness.textContent = offline?.textContent || text("offlinePending");
    readiness.classList.toggle("ready", !!offline?.classList.contains("ready"));
    body.scrollTop = 0;
    if (sheet.open) return;
    sheet.showModal();
    // Start reading at the top of the page rather than on a tab; Tab still reaches the tabs first.
    body.focus({ preventScroll: true });
  }

  // Switching pages replaces the address, so one Back always returns to the workspace.
  for (const tab of tabs) tab.addEventListener("click", (event) => {
    event.preventDefault();
    history.replaceState(history.state, "", `#${tab.dataset.section}`);
    show(tab.dataset.section as Section);
  });

  // License texts ship with the app; each is read only when someone opens it.
  for (const license of sheet.querySelectorAll<HTMLDetailsElement>("details[data-src]")) {
    license.addEventListener("toggle", async () => {
      const content = license.querySelector("pre")!;
      if (!license.open || content.textContent) return;
      try {
        const response = await fetch(license.dataset.src!);
        if (!response.ok) throw new Error(response.statusText);
        content.textContent = await response.text();
      } catch {
        content.textContent = text("licenseFailed");
      }
    });
  }

  routeDialog(sheet, sections, show);
}
