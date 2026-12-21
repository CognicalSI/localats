import { describe, expect, it } from "vitest";
import { normalizeText, normalizeWithOffsets } from "../src/ingest/normalize.js";
import { decodeBio } from "../src/structure/jd-resolver.js";
import { productionScopeRescue } from "../src/guardrails/skill-guard.js";
import type { BpeToken } from "../src/tokenizer/bpe-tokenizer.js";

describe("v1.1.1 normalized anchoring", () => {
  it("maps normalized code units back to raw UTF-16 spans", () => {
    const raw = "a\r\nb x\u00a0y ﬁnancial e\u0301 a\u200bb";
    const result = normalizeWithOffsets(raw);
    expect(result.text).toBe(normalizeText(raw));
    expect(result.text).toBe("a\nb x y financial é ab");
    expect(result.offsets).toHaveLength(result.text.length);
    for (let i = 0; i < result.text.length; i++) {
      const [start, end] = result.offsets[i];
      expect(start).toBeLessThan(end);
      expect(end).toBeLessThanOrEqual(raw.length);
      expect(normalizeText(raw.slice(start, end))).toContain(result.text[i]);
    }
  });

  it("emits finding text as an exact substring of the normalized job", () => {
    const raw = "Required:\r\n- Built ﬁnancial models with Python.\r\n";
    const job = normalizeText(raw);
    const tokens: BpeToken[] = [];
    let offset = 0;
    for (const char of job) {
      tokens.push({ id: 1, text: char, charStart: offset, charEnd: offset + char.length,
        byteStart: offset, byteEnd: offset + char.length });
      offset += char.length;
    }
    const logits = [[0, 0, 0, 0, 0], ...tokens.map(() => [0, 0, 1, 0, 0])];
    const decoded = decodeBio(job, tokens, logits);
    expect(decoded.length).toBeGreaterThan(0);
    for (const span of decoded) {
      expect(job.slice(span.charStart, span.charEnd)).toBe(span.quote);
    }
    expect(decoded.map((span) => span.quote).join(" ")).toContain("Built financial models with Python.");
    expect(raw.includes("Built financial models with Python.")).toBe(false);
    const anchored = normalizeWithOffsets(raw);
    expect(anchored.text).toContain("Built financial models with Python.");
  });

  it("rescues production-scope partials only with affirmative production evidence", () => {
    expect(productionScopeRescue("Production ownership of PyTorch.",
      "Engineer\n\nExperience:\n- Deployed and owned PyTorch models in production serving 200k daily users.")).toBe(true);
    expect(productionScopeRescue("Production ownership of Kubernetes.",
      "Engineer\n\nExperience:\n- Ran multi-region Kubernetes clusters with 300 nodes in production.")).toBe(true);
    expect(productionScopeRescue("Production ownership of PyTorch.", "Skills: PyTorch, Python")).toBe(false);
    expect(productionScopeRescue("Production ownership of PyTorch.",
      "Experience:\n- Built a PyTorch tutorial classifier for a course.")).toBe(false);
    expect(productionScopeRescue("Experience with PyTorch.",
      "Experience:\n- Deployed and owned PyTorch models in production serving 200k daily users.")).toBe(false);
  });

  it("requires every required skill for non-alternative multi-skill production rescues", () => {
    const both = "Experience:\n- Deployed Python services in production.\n- Ran Kubernetes clusters in production.";
    const onlyPython = "Experience:\n- Deployed Python services in production.\n- Operated Kubernetes clusters for internal testing.";
    expect(productionScopeRescue("Production ownership of Python and Kubernetes.", both)).toBe(true);
    expect(productionScopeRescue("Production ownership of Python and Kubernetes.", onlyPython)).toBe(false);
    expect(productionScopeRescue("Production ownership of Python or Kubernetes.", onlyPython)).toBe(true);
    expect(productionScopeRescue("Production ownership of Java 21 and Python.",
      "Experience:\n- Maintained Java 17 services in production.\n- Deployed Python services in production.")).toBe(false);
    expect(productionScopeRescue("Production ownership of Python and Kubernetes.",
      "Skills: Python, Kubernetes")).toBe(false);
    expect(productionScopeRescue("Production ownership of Python and Kubernetes.",
      "Experience:\n- Deployed Python services in production.")).toBe(false);
  });
});
