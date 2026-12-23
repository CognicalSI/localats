import type { Span as TextSpan } from "@cognical/localats";
import { mobile } from "./mobile-stepper";

export function supportLightDismiss(dialog: HTMLDialogElement) {
  if ("closedBy" in HTMLDialogElement.prototype) return;
  const outside = ({ clientX, clientY }: PointerEvent | MouseEvent) => {
    const box = dialog.getBoundingClientRect();
    return clientX < box.left || clientX > box.right || clientY < box.top || clientY > box.bottom;
  };
  let downOutside = false;
  dialog.addEventListener("pointerdown", (event) => {
    downOutside = event.target === dialog && outside(event);
  });
  dialog.addEventListener("click", (event) => {
    if (downOutside && event.target === dialog && outside(event)) dialog.close();
    downOutside = false;
  });
}

function markEvidence(container: HTMLElement, resume: string, spans: TextSpan[]) {
  const byStart = [...spans].sort((a, b) => a.charStart - b.charStart);
  const content = document.createDocumentFragment();
  let offset = 0;
  for (const span of byStart) {
    if (span.charStart < offset || resume.slice(span.charStart, span.charEnd) !== span.quote) continue;
    content.append(resume.slice(offset, span.charStart));
    const highlight = document.createElement("mark");
    highlight.textContent = span.quote;
    content.append(highlight);
    offset = span.charEnd;
  }
  content.append(resume.slice(offset));
  container.replaceChildren(content);
  return container.querySelector("mark");
}

export function createEvidenceViewer() {
  const desk = document.querySelector<HTMLElement>("#canonical")!;
  const input = document.querySelector<HTMLTextAreaElement>("#resume-text")!;
  input.addEventListener("scroll", () => { desk.scrollTop = input.scrollTop; });
  const dialog = document.querySelector<HTMLDialogElement>("#evidence-dialog")!;
  const sheet = document.querySelector<HTMLElement>("#dialog-evidence")!;
  const note = document.querySelector<HTMLElement>("#evidence-note")!;
  const subject = document.querySelector<HTMLElement>("#evidence-for")!;
  supportLightDismiss(dialog);
  mobile.addEventListener("change", () => { if (!mobile.matches && dialog.open) dialog.close(); });
  document.querySelector("#evidence-hide")!.addEventListener("click", () => {
    document.querySelector<HTMLDetailsElement>("#findings details[open]")?.removeAttribute("open");
  });

  function reveal(container: HTMLElement, resume: string, spans: TextSpan[], emphasize: boolean) {
    const mark = markEvidence(container, resume, spans);
    if (!mark) return false;
    container.scrollTop += mark.getBoundingClientRect().top - container.getBoundingClientRect().top - 24;
    if (container === desk) input.scrollTop = container.scrollTop;
    if (emphasize) mark.classList.add("pulse");
    return true;
  }

  return {
    update(resume: string) {
      if (dialog.open) dialog.close();
      markEvidence(desk, resume, []);
      sheet.replaceChildren();
      note.hidden = true;
      subject.replaceChildren();
    },
    show(resume: string, spans: TextSpan[], openSheet: boolean, requirement: string) {
      if (mobile.matches && openSheet) {
        dialog.showModal();
        reveal(sheet, resume, spans, false);
      } else if (!mobile.matches) {
        if (openSheet) document.querySelector<HTMLButtonElement>('[data-focus="report"] [data-expand="report"]')?.click();
        // Show the note first so the editor has its final height before scrolling to the mark.
        subject.textContent = requirement;
        note.hidden = false;
        note.hidden = !reveal(desk, resume, spans, openSheet);
        if (note.hidden) subject.replaceChildren();
      }
    },
  };
}
