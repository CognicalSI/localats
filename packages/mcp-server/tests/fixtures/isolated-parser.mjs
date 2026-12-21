import { writeSync } from "node:fs";
import { serveChild } from "../../dist/child-process.js";
import { PARSER_LIMITS } from "../../dist/parser-supervisor.js";

writeSync(1, "parser native output");
writeSync(2, "parser native warning");
serveChild(PARSER_LIMITS, async (bytes) => {
  const text = new TextDecoder().decode(bytes);
  if (text === "hang") Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
  if (text === "crash") process.kill(process.pid, "SIGKILL");
  return { format: "txt", prepared: { text, warnings: [] }, wordCount: 1,
    estimatedTokens: 1, ocrRequired: false, hiddenTextSuspected: false, uncertainLayout: false,
    warnings: [String(process.pid)] };
});
