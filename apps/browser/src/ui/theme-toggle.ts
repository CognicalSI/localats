const key = "localats-color-scheme";
const meta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]')!;
const system = matchMedia("(prefers-color-scheme: dark)");
const systemScheme = () => system.matches ? "dark" : "light";
const activeScheme = () => meta.content === "light dark" ? systemScheme() : meta.content;

function syncCheckerLinks() {
  for (const link of document.querySelectorAll<HTMLAnchorElement>("[data-checker-link]")) {
    const url = new URL(link.href);
    url.searchParams.set("theme", activeScheme());
    link.href = url.href;
  }
}

for (const button of document.querySelectorAll<HTMLButtonElement>("[data-theme-toggle]")) {
  button.dataset.ready = "";
  button.addEventListener("click", () => {
    const next = activeScheme() === "light" ? "dark" : "light";
    meta.content = next === systemScheme() ? "light dark" : next;
    try {
      if (meta.content === "light dark") localStorage.removeItem(key);
      else localStorage.setItem(key, next);
    } catch {}
    const url = new URL(location.href);
    if (url.searchParams.has("theme")) {
      url.searchParams.delete("theme");
      history.replaceState(null, "", url);
    }
    syncCheckerLinks();
  });
}

window.addEventListener("storage", ({ key: changed, newValue }) => {
  if (changed === key || changed === null) {
    meta.content = newValue === "light" || newValue === "dark" ? newValue : "light dark";
    syncCheckerLinks();
  }
});
system.addEventListener("change", syncCheckerLinks);
syncCheckerLinks();
