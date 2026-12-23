import "./benchmarks.css";
import { routeDialog } from "./hash-dialog";

export function setupBenchmarks() {
  const dialog = document.querySelector<HTMLDialogElement>("#benchmarks-dialog")!;
  const body = dialog.querySelector<HTMLElement>(".sheet-body")!;
  routeDialog(dialog, ["benchmarks"] as const, () => {
    if (dialog.open) return;
    body.scrollTop = 0;
    dialog.showModal();
    body.focus({ preventScroll: true });
  });
}
