import { text } from "../i18n";

/** Registers the offline service worker and keeps the status bar's connection line current. The model line beside
 * it belongs to the model status. */
export function startRuntimeStatus() {
  const offline = document.querySelector<HTMLElement>("#offline-status")!;
  let ready = false;
  let failed = false;
  function connection() {
    offline.classList.toggle("ready", ready && navigator.onLine);
    offline.textContent = !navigator.onLine ? text("offline")
      : ready ? text("ready") : failed ? text("offlineUnavailable")
      : import.meta.env.PROD ? text("preparing") : "";
  }
  window.addEventListener("online", connection);
  window.addEventListener("offline", connection);
  connection();
  if (import.meta.env.PROD && "serviceWorker" in navigator) {
    if (navigator.serviceWorker.controller) {
      ready = true;
      connection();
      return;
    }
    void navigator.serviceWorker.register("/sw.js", { updateViaCache: "all" }).then(async (registration) => {
      const worker = registration.installing;
      worker?.addEventListener("statechange", () => {
        if (worker.state === "redundant" && !registration.active) {
          failed = true;
          connection();
        }
      });
      await navigator.serviceWorker.ready;
      ready = true;
      connection();
    }).catch(() => { failed = true; connection(); });
  }
}
