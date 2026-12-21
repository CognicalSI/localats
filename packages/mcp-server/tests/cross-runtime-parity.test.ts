import { execFile, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { packFixture, tempDirectory, writeFlatPack } from "./helpers.js";
import { readerOnnx } from "./fixtures/reader-onnx.js";

const run = promisify(execFile);
const fixturePath = fileURLToPath(new URL("../../spec/conformance/multi_window_parity.golden.json", import.meta.url));
const pythonSdk = fileURLToPath(new URL("../../sdk-py", import.meta.url));
const localPython = fileURLToPath(new URL("../.cache/parity-venv/bin/python", import.meta.url));
const python = process.env.LOCALATS_PARITY_PYTHON ?? (existsSync(localPython) ? localPython : "python3");
const pythonReady = spawnSync(python, ["-c", "import onnxruntime; import numpy"], { stdio: "ignore" }).status === 0;

type Probe = Record<"bio" | "support" | "evidence", string>;
interface Report {
  windowCount: number; jdTokens: number;
  findings: Array<{ probabilities: Record<string, number> } & Record<string, unknown>>;
}
interface Receipt {
  ort: string;
  platform: string;
  arch: string;
  provider: string;
  modelSha256: string;
  tokenizerSha256: string;
  coverage: { id: string; capacity: number; resumeTokens: number; probes: Probe[]; reports: Report[] }[];
}

it.skipIf(!pythonReady && process.env.LOCALATS_PARITY_PYTHON === undefined)("matches native Node and Python ORT on computed window boundaries, reports and logits", async () => {
  expect(pythonReady, "LOCALATS_PARITY_PYTHON must be able to import onnxruntime and numpy").toBe(true);
  const pack = await tempDirectory();
  try {
    const synthetic = packFixture("parity", "1.1.0", readerOnnx([7.75, 0.9, -0.5, -1.25]));
    await writeFlatPack(pack.path, synthetic);
    const options = { maxBuffer: 16 * 1024 * 1024, timeout: 20_000 };
    const [nodeRun, pythonRun] = await Promise.all([
      run(process.execPath, [fileURLToPath(new URL("./fixtures/parity-node.mjs", import.meta.url)), fixturePath, pack.path], options),
      run(python, [fileURLToPath(new URL("./fixtures/parity-python.py", import.meta.url)), fixturePath, pack.path], {
        ...options, env: { ...process.env, PYTHONPATH: pythonSdk, PYTHONDONTWRITEBYTECODE: "1" },
      }),
    ]);
    const node: Receipt = JSON.parse(nodeRun.stdout);
    const py: Receipt = JSON.parse(pythonRun.stdout);
    expect(node).toMatchObject({ ort: "1.22.0", provider: "cpu", modelSha256: synthetic.pack.manifest.sha256,
      tokenizerSha256: synthetic.pack.manifest.tokenizerSha256 });
    expect(py).toMatchObject({ provider: "CPUExecutionProvider", modelSha256: node.modelSha256, tokenizerSha256: node.tokenizerSha256 });
    const expected = JSON.parse(readFileSync(fixturePath, "utf8")).cases.filter(({ op }: { op: string }) => op === "multi_window");
    expect(node.coverage).toHaveLength(expected.length);
    expect(py.coverage).toHaveLength(expected.length);
    let maxLogitDelta = 0;
    let maxProbabilityDelta = 0;
    for (const [i, js] of node.coverage.entries()) {
      const { probes, reports, ...context } = js;
      const { probes: pyProbes, reports: pyReports, ...pyContext } = py.coverage[i];
      expect(context).toEqual(pyContext);
      expect(context).toEqual({ id: expected[i].id, capacity: expected[i].expected.capacity, resumeTokens: expected[i].expected.resumeTokens });
      expect(probes).toHaveLength(pyProbes.length);
      expect(probes).toHaveLength(expected[i].expected.windows.length);
      for (const [j, probe] of probes.entries()) {
        for (const head of ["bio", "support", "evidence"] as const) {
          const left = Buffer.from(probe[head], "base64");
          const right = Buffer.from(pyProbes[j][head], "base64");
          expect(left.length).toBe(right.length);
          for (let offset = 0; offset < left.length; offset += 4) {
            maxLogitDelta = Math.max(maxLogitDelta, Math.abs(left.readFloatLE(offset) - right.readFloatLE(offset)));
          }
        }
      }
      expect(reports).toHaveLength(pyReports.length);
      for (const [j, { findings, ...summary }] of reports.entries()) {
        const { findings: otherFindings, ...otherSummary } = pyReports[j];
        expect(summary).toEqual(otherSummary);
        expect(summary.jdTokens).toBe(Math.max(...expected[i].expected.batches));
        expect(summary.windowCount).toBe(expected[i].expected.windows.length);
        expect(findings).toHaveLength(otherFindings.length);
        expect(findings.length).toBeGreaterThan(0);
        for (const [k, { probabilities, ...finding }] of findings.entries()) {
          const { probabilities: otherProbabilities, ...otherFinding } = otherFindings[k];
          expect(finding).toEqual(otherFinding);
          for (const label of Object.keys(probabilities)) {
            maxProbabilityDelta = Math.max(maxProbabilityDelta, Math.abs(probabilities[label] - otherProbabilities[label]));
          }
        }
      }
    }
    expect(maxLogitDelta).toBeLessThanOrEqual(1e-4);
    expect(maxProbabilityDelta).toBeLessThanOrEqual(1e-4);
    console.info(JSON.stringify({ nodeOrt: node.ort, nodePlatform: node.platform, nodeArch: node.arch,
      nodeProvider: node.provider, pythonOrt: py.ort, pythonPlatform: py.platform, pythonArch: py.arch,
      pythonProvider: py.provider, modelSha256: node.modelSha256, tokenizerSha256: node.tokenizerSha256,
      executionProfileId: "localats-v1-4096-strict", evaluationDate: "2026-12-18",
      normalization: "SDK canonical text normalization", maxLogitDelta, maxProbabilityDelta,
      boundaryCases: node.coverage.length, audits: node.coverage.reduce((sum, row) => sum + row.reports.length, 0) }));
  } finally { await pack.close(); }
}, 25_000);
