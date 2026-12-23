/**
 * Keeps a modal dialog in step with the address: `show` runs while the hash names one of its pages, and the
 * dialog closes when the hash moves on, so links can point at a page and Back closes it. Closing the dialog
 * steps back over the history entry its opening added, or clears the hash when the page was the landing address.
 */
export function routeDialog<Page extends string>(dialog: HTMLDialogElement, pages: readonly Page[], show: (page: Page) => void) {
  const owns = (value: string): value is Page => (pages as readonly string[]).includes(value);
  /** True when opening the dialog added a history entry, so closing it should step back over that entry. */
  let pushed = false;

  function sync(navigated: boolean) {
    const id = location.hash.slice(1);
    if (owns(id)) {
      if (!dialog.open) pushed = navigated;
      show(id);
    } else if (dialog.open) {
      pushed = false;
      dialog.close();
    }
  }

  window.addEventListener("hashchange", () => sync(true));
  dialog.addEventListener("close", () => {
    dialog.returnValue = "";
    if (!owns(location.hash.slice(1))) return;
    if (pushed) history.back();
    else history.replaceState(history.state, "", location.pathname + location.search);
    pushed = false;
  });
  sync(false);
}
