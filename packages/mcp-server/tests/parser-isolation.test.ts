import { strToU8, zipSync } from "fflate";
import { expect, it } from "vitest";
import { DocumentParserSupervisor } from "../dist/parser-supervisor.js";
import { MAX_FILE_BYTES } from "../dist/file-broker.js";

function docx(paragraph: string) {
  return zipSync({ "word/document.xml": strToU8(`<w:document><w:p><w:r><w:t>${paragraph}</w:t></w:r></w:p></w:document>`) });
}

it("parses actual DOCX bytes inside the worker and preserves diagnostics", async () => {
  const parser = new DocumentParserSupervisor();
  try {
    await expect(parser.extract(docx("Built reliable services"))).resolves.toEqual({
      format: "docx", prepared: { text: "Built reliable services", warnings: [], hiddenTextDetected: false,
        uncertainLayout: false },
      wordCount: 3, estimatedTokens: 6, ocrRequired: false, hiddenTextSuspected: false, uncertainLayout: false, warnings: [],
    });
  } finally { await parser.dispose(); }
});

it("rejects excessive DOCX expansion and oversized IPC inputs, then parses another document", async () => {
  const parser = new DocumentParserSupervisor();
  try {
    await expect(parser.extract(docx("x".repeat(1_000_000)))).rejects.toMatchObject({ code: "PARSE_FAILED" });
    await expect(parser.extract(new Uint8Array(MAX_FILE_BYTES + 1))).rejects.toMatchObject({ code: "FILE_LIMIT_EXCEEDED" });
    await expect(parser.extract(strToU8("hello world"))).resolves.toMatchObject({ format: "txt", wordCount: 2 });
  } finally { await parser.dispose(); }
});

it("kills a hung parser, drains native streams and starts a fresh process for the next request", async () => {
  const parser = new DocumentParserSupervisor({
    timeoutMs: 600, worker: new URL("./fixtures/isolated-parser.mjs", import.meta.url),
  });
  try {
    const first = await parser.extract(strToU8("first"));
    const firstPid = Number(first.warnings[0]);
    await expect(parser.extract(strToU8("hang"))).rejects.toMatchObject({ code: "TIMEOUT", retryable: true });
    expect(() => process.kill(firstPid, 0)).toThrow();
    const last = await parser.extract(strToU8("last"));
    expect(last.warnings[0]).not.toEqual(first.warnings[0]);
    expect(parser.streamCounts).toEqual({
      stdoutBytes: 2 * Buffer.byteLength("parser native output"), stderrBytes: 2 * Buffer.byteLength("parser native warning"),
    });
  } finally { await parser.dispose(); }
});

it("recovers from an unexpected parser crash and rejects operations after disposal", async () => {
  const parser = new DocumentParserSupervisor({ worker: new URL("./fixtures/isolated-parser.mjs", import.meta.url) });
  try {
    await expect(parser.extract(strToU8("crash"))).rejects.toMatchObject({ code: "PARSE_FAILED", retryable: true });
    await expect(parser.extract(strToU8("after"))).resolves.toMatchObject({ prepared: { text: "after" } });
  } finally { await parser.dispose(); }
  await expect(parser.extract(strToU8("closed"))).rejects.toMatchObject({ code: "CANCELLED" });
});
