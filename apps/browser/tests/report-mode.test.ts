import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { auditModeNotice, feedbackHref, runtimeLabel } from "../src/ui/report-mode";

const messages = JSON.parse(readFileSync(fileURLToPath(new URL("../src/i18n/en.json", import.meta.url)), "utf8"));

describe("audit-mode banner and feedback link", () => {
  it("shows a banner only for rule-based preview and keeps neural audits clean", () => {
    expect(auditModeNotice("wasm")).toBeUndefined();
    expect(auditModeNotice("webgpu")).toBeUndefined();
    expect(auditModeNotice("preview")).toEqual({
      dataEngine: "preview", titleKey: "auditModePreviewTitle", bodyKey: "auditModePreviewBody",
    });
    expect(messages.auditModePreviewTitle).toBe("Rule-based preview only");
    expect(messages.auditModePreviewBody).toContain("No neural model ran");
  });

  it("builds a feedback mailto with runtime only and no document text", () => {
    expect(runtimeLabel("preview")).toBe("Rule-based preview");
    expect(runtimeLabel("wasm")).toBe("ONNX WASM");
    expect(runtimeLabel("webgpu")).toBe("ONNX WebGPU");
    for (const engine of ["preview", "wasm", "webgpu"] as const) {
      const href = feedbackHref(engine);
      expect(href).toMatch(/^mailto:hello@localats\.com\?subject=LocalATS%20feedback&body=/);
      expect(decodeURIComponent(href)).toContain(`Runtime: ${runtimeLabel(engine)}`);
      expect(decodeURIComponent(href)).toContain("Please do not include résumé or job description text.");
    }
    expect(messages.feedbackLink).toBe("Share feedback");
    expect(messages.feedbackNote).toContain("No résumé or job text is attached or sent.");
    const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
    expect(html).toMatch(/<a id="feedback-link"[^>]*href="mailto:hello@localats\.com"/);
  });
});
