import { writeSync } from "node:fs";
import { serveChild } from "../../dist/child-process.js";
import { INFERENCE_LIMITS } from "../../dist/inference-supervisor.js";

writeSync(1, "inference native output");
writeSync(2, "inference native warning");
serveChild(INFERENCE_LIMITS, async ({ identity, input }) => {
  if (input.jobDescription === "crash") process.kill(process.pid, "SIGKILL");
  if (input.jobDescription === "hang") Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
  return { identity, report: { model: { id: identity.modelId, version: identity.modelVersion,
    runtime: identity.runtime, sha256: identity.modelSha256 } } };
});
