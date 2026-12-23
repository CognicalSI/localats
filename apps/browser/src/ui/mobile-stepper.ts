type Step = 1 | 2 | 3;
export const mobile = matchMedia("(max-width: 959px)");

export function createStepper() {
  const controls = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-step]"));
  const panels = Array.from(document.querySelectorAll<HTMLElement>("[data-step-panel]"));
  const workbench = document.querySelector<HTMLElement>(".workbench")!;
  let current: Step = 1;
  let allowed: Step = 1;

  function update() {
    for (const control of controls) {
      const step = Number(control.dataset.step);
      control.disabled = step > allowed;
      if (step === current) control.setAttribute("aria-current", "step");
      else control.removeAttribute("aria-current");
    }
    workbench.dataset.stage = String(current);
    for (const panel of panels) panel.hidden = mobile.matches && Number(panel.dataset.stepPanel) !== current;
  }

  function go(step: Step) {
    if (step > allowed) return;
    current = step;
    update();
    const target = step === 3 ? "#results-title" : step === 2 ? "#job-title" : "#resume-title";
    document.querySelector<HTMLElement>(target)?.focus({ preventScroll: true });
  }

  for (const control of controls) control.addEventListener("click", () => go(Number(control.dataset.step) as Step));
  mobile.addEventListener("change", update);
  update();
  return {
    go,
    allow(step: Step) {
      allowed = step;
      if (current > allowed) current = allowed;
      update();
    },
  };
}
