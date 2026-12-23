import { describe, expect, it } from "vitest";
import { extractPdfResume } from "@cognical/localats/ingest";
import { parseTimeline } from "@cognical/localats/rules";

const extractPdf = async (bytes: Uint8Array) => (await extractPdfResume(bytes)).text;
import { fixtures, makePdf } from "./fixtures/pdf-fixtures";

describe("PDF acceptance fixtures", () => {
  it("reads a single column in reading order", async () => {
    const text = await extractPdf(fixtures.single.slice());
    expect(text).toMatch(/Alex Rivera[\s\S]*Backend engineering[\s\S]*Operated Kubernetes/);
  }, 15_000);

  it("reads the main column before a staggered sidebar", async () => {
    const text = await extractPdf(fixtures.sidebar.slice());
    expect(text).toMatch(/Experience[\s\S]*Operated Kubernetes[\s\S]*payments services[\s\S]*Education[\s\S]*computer science/);
  });

  it("counts the earliest role without counting an education sidebar as work", async () => {
    const document = await extractPdfResume(fixtures.earliestRole.slice());
    const timeline = parseTimeline(document.text, "2026-12-18");
    expect(document.pageExtractions[0].layout).toBe("two-column");
    expect(timeline.intervals.map(({ quote }) => quote)).toContain("June, 2015 - Dec 2018");
    expect(timeline.excludedIntervals).toEqual([expect.objectContaining({ quote: "2011 - 2015", reason: "education" })]);
    expect(timeline.careerYears).toBe(104 / 12);
  });

  it("keeps table roles paired with their dates", async () => {
    const text = await extractPdf(fixtures.table.slice());
    const timeline = parseTimeline(text, "2026-12-18");
    expect(text).toMatch(/Backend engineer[^\n]*January 2018 to December 2024/);
    expect(text).toMatch(/Platform engineer[^\n]*June 2020 to December 2021/);
    expect(timeline.intervals).toHaveLength(2);
    expect(timeline.careerYears).toBe(7);
  });

  it("normalizes ligatures", async () => {
    expect(await extractPdf(fixtures.ligatures.slice())).toBe("Optimized the file upload and configured automated checks for the workflow.");
  });

  it("keeps two columns separate below a full-width top header band", async () => {
    const pdf = makePdf([[
      [30, 770, "Alex Rivera — Senior Backend Engineer, distributed systems, payments, and cloud infrastructure."],
      ...Array.from({ length: 8 }, (_, i) => [30, 730 - 24 * i, `Experience bullet ${i} for platform delivery.`] as [number, number, string]),
      ...Array.from({ length: 8 }, (_, i) => [350, 736 - 24 * i, `Skills entry ${i} for backend systems.`] as [number, number, string]),
    ]]);
    const text = await extractPdf(pdf.slice());
    expect(text.split("\n")[0]).toMatch(/Alex Rivera/);
    expect(text.indexOf("Experience bullet 7")).toBeLessThan(text.indexOf("Skills entry 0"));
    const page = await extractPdfResume(pdf.slice());
    expect(page.pageExtractions[0].layout).toBe("two-column");
  });

  it("removes repeated headers and page numbers", async () => {
    const text = await extractPdf(fixtures.repeated.slice());
    expect(text.match(/Alex Rivera/g)).toHaveLength(1);
    expect(text).not.toContain("Page ");
    expect(text).toContain("rollouts and reporting");
  });

  it("rejects an image-only scan", async () => {
    expect((await extractPdfResume(fixtures.scanned.slice())).isScanned).toBe(true);
  });

  it("emits per-page OCR warnings for mixed scanned and text pages", async () => {
    const mixed = makePdf([
      [[45, 740, "Visible resume text with enough characters to avoid the document scan threshold."]],
      [],
    ]);
    const extracted = await extractPdfResume(mixed);
    expect(extracted.isScanned).toBe(false);
    expect(extracted.warnings.some((warning) => /page 2/i.test(warning) && /OCR/i.test(warning))).toBe(true);
  });

  it("rejects an invalid PDF", async () => {
    await expect(extractPdf(fixtures.corrupt.slice())).rejects.toThrow();
  });
});
