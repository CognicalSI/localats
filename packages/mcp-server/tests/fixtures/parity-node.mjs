import { readFile } from "node:fs/promises";
import { join } from "node:path";

for (const key of ["window", "document", "Worker", "navigator", "caches", "self"]) {
  delete globalThis[key];
  if (key in globalThis) throw new Error("Unexpected browser global");
}
const { createNodeBackend } = await import("@cognical/localats/node");
const { createLocalATS, LOCALATS_V1_EXECUTION_PROFILE: profile } = await import("@cognical/localats");
const { planJobBatches } = await import("../../../sdk-ts/dist/inference/pipeline.js");
const { planWindows } = await import("../../../sdk-ts/dist/inference/windowing.js");
const { env } = await import("onnxruntime-node");

const [fixturePath, packPath] = process.argv.slice(2);
const fixture = JSON.parse(await readFile(fixturePath, "utf8"));
const manifest = JSON.parse(await readFile(join(packPath, "model_manifest.json"), "utf8"));
const backend = createNodeBackend({
  manifest,
  bytes: await readFile(join(packPath, manifest.filename)),
  tokenizerBytes: await readFile(join(packPath, "tokenizer.json")),
}, undefined, { ...profile, intraOpNumThreads: 1 });
const engine = await createLocalATS({ backend, policy: profile.policy });
const coverage = [];
const encode = (value) => Buffer.from(Float32Array.from(value.flat()).buffer).toString("base64");

try {
  for (const item of fixture.cases.filter(({ op }) => op === "multi_window")) {
    const tokenizer = backend.tokenizer;
    const job = item.job + "x".repeat(item.jdTokenTarget === undefined ? 0 : item.jdTokenTarget - tokenizer.encode(item.job).length);
    const batches = planJobBatches(job, tokenizer.encodeWithOffsets(job), Math.floor(profile.maxTokens * 35 / 100));
    const jdTokens = Math.max(...batches.map(({ tokens }) => tokens.length));
    const capacity = profile.maxTokens - jdTokens - 3;
    const resume = item.resume + "x".repeat(capacity + item.resumeDelta - tokenizer.encode(item.resume).length);
    const resumeTokens = tokenizer.encodeWithOffsets(resume);
    const windows = planWindows(resume, resumeTokens, capacity, profile.windowOverlapTokens);
    const probes = [];
    for (const { tokenStart, tokenEnd } of windows) {
      const jobIds = batches[0].tokens.map(({ id }) => id);
      const selected = resumeTokens.slice(tokenStart, tokenEnd).map(({ id }) => id);
      const inputIds = [tokenizer.clsId, ...jobIds, tokenizer.sepId, ...selected, tokenizer.sepId];
      const output = await backend.score({ inputIds, resumeStart: jobIds.length + 2,
        membership: [inputIds.map((_, index) => index === 1 ? 1 : 0)] });
      probes.push(Object.fromEntries(Object.entries(output).map(([head, data]) => [head, encode(data)])));
    }

    const reports = [];
    for (const policy of item.policies) {
      const { score, findings, documentDiagnostics } = await engine.audit({
        resume, jobDescription: job, evaluationDate: "2026-12-18", policy,
      });
      reports.push({ policy, score, coverageComplete: documentDiagnostics.coverageComplete,
        jdTokens: documentDiagnostics.jdTokens, windowCount: documentDiagnostics.windowCount,
        findings: findings.map(({ reqId, text, label, necessity, trace, probabilities, evidenceSpans }) => ({
          reqId, text, label, necessity, trace, probabilities,
          evidence: evidenceSpans.map(({ charStart, charEnd, source }) => [charStart, charEnd, source]),
        })),
      });
    }
    coverage.push({ id: item.id, capacity, resumeTokens: resumeTokens.length, probes, reports });
  }
} finally {
  await engine.dispose();
}
process.stdout.write(JSON.stringify({
  ort: env.versions.node, platform: process.platform, arch: process.arch, provider: "cpu",
  modelSha256: manifest.sha256, tokenizerSha256: manifest.tokenizerSha256, coverage,
}));
