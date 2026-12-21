import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ByteLevelBpeTokenizer, createLocalATS, normalizeWithOffsets, resolveModelPack, assessLanguage, assessSegment, LOCALATS_V1_EXECUTION_PROFILE, DEFAULT_PACK_CATALOG } from "../src/index.js";
import type { EvidenceSpan, Label, Policy } from "../src/types.js";
import { parseDateRanges } from "../src/structure/date-parser.js";
import { parseTimeline } from "../src/structure/timeline.js";
import { resolveRequirements, trimJob } from "../src/structure/jd-resolver.js";
import type { decodeBio } from "../src/structure/jd-resolver.js";
import { expandImpliedSkills, matchTechSkills } from "../src/structure/tech-skills.js";
import { auditCopy } from "../src/guardrails/copy-guard.js";
import { scoreCoverage } from "../src/guardrails/scorer.js";
import { productionScopeRescue, skillGuard } from "../src/guardrails/skill-guard.js";
import { tenureGuard } from "../src/guardrails/tenure-guard.js";
import { planJobBatches } from "../src/inference/pipeline.js";
import { planWindows } from "../src/inference/windowing.js";
import { calibrate } from "../src/inference/calibration.js";
import { projectEvidence, selectEvidence, mergePredictions } from "../src/inference/evidence.js";

import { calibration, MockReader } from "./helpers/reader.js";

const evaluationDate = "2026-12-18";
interface Case {
  id: string;
  op: string;
  expected: unknown;
  text?: string;
  resume?: string;
  job?: string;
  overrides?: object;
  uncertain?: boolean;
  decoded?: ReturnType<typeof decodeBio>;
  preamble?: string;
  repeat?: number;
  limit?: number;
  evidence?: string[];
  requirements?: Parameters<typeof auditCopy>[2];
  label?: Label;
  capacity?: number;
  overlap?: number;
  lineLogits?: number[];
  skills?: string[];
  ids?: string[];
  predictions?: { logits: number[]; evidence: EvidenceSpan[] }[];
  calibration?: typeof calibration;
  findings?: Parameters<typeof scoreCoverage>[0];
  policy?: Policy;
  denied?: boolean;
  coverage?: Parameters<typeof scoreCoverage>[2];
  attentionMasses?: number[];
  routing?: Parameters<typeof resolveModelPack>[0];
  jdTokenTarget?: number;
  resumeDelta?: number;
  policies?: Policy[];
}
interface Fixture { schemaVersion: string; tokenizer?: object; routerData?: object; cases: Case[] }

async function runCase(row: Case, fixture: Fixture): Promise<unknown> {
  const { text = "", resume = "", job = "" } = row;
  const tokenizer = new ByteLevelBpeTokenizer(fixture.tokenizer ?? { model: { type: "BPE", vocab: {} } });
  switch (row.op) {
    case "tokenize": return new ByteLevelBpeTokenizer({ ...fixture.tokenizer, ...row.overrides }).encodeWithOffsets(text);
    case "dates": return parseDateRanges(text, evaluationDate);
    case "timeline": return parseTimeline(text, evaluationDate, row.uncertain);
    case "requirements": return resolveRequirements(job, row.decoded);
    case "trim": {
      const full = row.preamble!.repeat(row.repeat!) + job;
      const tokens = tokenizer.encodeWithOffsets(full);
      const selected = trimJob(full, tokens, row.limit!);
      return { total: tokens.length, selected: selected.length, text: selected.map((t) => t.text).join("") };
    }
    case "copy": {
      const requirements = row.requirements ?? resolveRequirements(job);
      const evidenceSpans = (row.evidence ?? []).map((quote, index) => ({
        quote, charStart: resume.indexOf(quote), charEnd: resume.indexOf(quote) + quote.length,
        lineNumber: 1, attentionMass: row.attentionMasses?.[index] ?? 1, source: "neural" as const,
      }));
      return auditCopy(resume, job, requirements, requirements.map(({ reqId }) => ({ reqId, label: "supported", evidenceSpans })));
    }
    case "tenure": return tenureGuard(row.label!, text, parseTimeline(resume, evaluationDate, row.uncertain), { resume, denied: row.denied ?? false });
    case "skills": return skillGuard(text, resume);
    case "tech_skills": {
      const matched = text ? matchTechSkills(text).map(({ id }) => id) : [];
      return { matched, expanded: expandImpliedSkills(row.ids ?? matched) };
    }
    case "production_rescue": return productionScopeRescue(text, resume);
    case "normalize_offsets": { const { text: normalized, offsets } = normalizeWithOffsets(text); return { text: normalized, offsets }; }
    case "windows": return planWindows(text, tokenizer.encodeWithOffsets(text), row.capacity!, row.overlap);
    case "evidence": {
      const tokens = tokenizer.encodeWithOffsets(text);
      const logits = tokens.map(({ charStart }) => row.lineLogits![text.slice(0, charStart).split("\n").length - 1]);
      return selectEvidence(projectEvidence(text, tokens, logits), row.skills ?? []);
    }
    case "merge": return mergePredictions(row.predictions!.map(({ logits, evidence }) => ({
      ...calibrate(logits, row.calibration ?? calibration), evidence,
    })), row.skills ?? []);
    case "scoring": return scoreCoverage(row.findings!, row.policy, row.coverage);
    case "pack_catalog": return DEFAULT_PACK_CATALOG;
    case "resolve_model_pack": {
      const input = row.routing!;
      const result = resolveModelPack(input);
      return { jobLanguage: assessLanguage(input.jdText), jobSegment: assessSegment(input.jdText),
        ...(input.resumeText != null && { resumeLanguage: assessLanguage(input.resumeText) }),
        result: result.ok ? { ok: true, modelId: result.pack.id, routing: result.routing } : result };
    }
    case "multi_window": {
      const profile = LOCALATS_V1_EXECUTION_PROFILE;
      const jobLimit = Math.floor(profile.maxTokens * 35 / 100);
      const jd = row.jdTokenTarget === undefined ? job
        : job + "x".repeat(row.jdTokenTarget - tokenizer.encode(job).length);
      const jobTokens = tokenizer.encodeWithOffsets(jd);
      const batches = planJobBatches(jd, jobTokens, jobLimit).map((batch) => batch.tokens.length);
      const capacity = profile.maxTokens - Math.max(...batches) - 3;
      const resumeText = resume + "x".repeat(capacity + row.resumeDelta! - tokenizer.encode(resume).length);
      const resumeTokens = tokenizer.encodeWithOffsets(resumeText);
      const windows = planWindows(resumeText, resumeTokens, capacity, profile.windowOverlapTokens);
      const reader = new class extends MockReader {
        override readonly maxTokens = profile.maxTokens;
        readonly windowMaxTokens = profile.windowMaxTokens;
        readonly windowOverlapTokens = profile.windowOverlapTokens;
      }(tokenizer);
      const ats = await createLocalATS({ backend: reader });
      try {
        const reports = [];
        for (const policy of row.policies!) {
          const { score, findings, documentDiagnostics } = await ats.audit({
            evaluationDate, policy, resume: resumeText, jobDescription: jd,
          });
          if (documentDiagnostics.windowCount !== windows.length || documentDiagnostics.jdTokens !== Math.max(...batches)) {
            throw new Error("Audit used different windows or job batches");
          }
          reports.push({ policy, score, coverageComplete: documentDiagnostics.coverageComplete,
            findings: findings.map(({ reqId, text, necessity, label, probabilities, evidenceSpans, trace }) => ({
              reqId, textSha256: createHash("sha256").update(text).digest("hex"), necessity, label, probabilities,
              evidence: evidenceSpans.map(({ charStart, charEnd }) => [charStart, charEnd]), trace,
            })) });
        }
        return { jobTokens: jobTokens.length, jobLimit, batches, capacity, resumeTokens: resumeTokens.length,
          windows, maxObservedInput: Math.max(...reader.calls.map((call) => call.inputIds.length)), reports };
      } finally {
        await ats.dispose();
      }
    }
    case "audit": {
      const ats = await createLocalATS({ backend: new MockReader(tokenizer) });
      try { return await ats.audit({ resume, jobDescription: job, evaluationDate }); }
      finally { await ats.dispose(); }
    }
    default: throw new Error(`Unknown fixture operation ${row.op}`);
  }
}

function canonical(value: unknown): unknown {
  if (typeof value === "number") return Number(value.toFixed(12));
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined).map(([k, v]) => [k, canonical(v)]));
  }
  return value;
}

const dir = new URL("../../spec/conformance/", import.meta.url);
for (const name of readdirSync(dir).filter((name) => name.endsWith(".golden.json")).sort()) {
  const fixture: Fixture = JSON.parse(readFileSync(new URL(name, dir), "utf8"));
  describe(name, () => {
    if (fixture.routerData) it("freezes router data and detector policy", () => {
      const runtimeData = new URL("../src/catalog/router-data.json", import.meta.url);
      expect(JSON.parse(readFileSync(runtimeData, "utf8"))).toEqual(fixture.routerData);
    });
    if (fixture.schemaVersion !== "localats.conformance.v1") throw new Error("Unexpected fixture version");
    for (const row of fixture.cases) it(row.id, async () => {
      expect(canonical(await runCase(row, fixture))).toEqual(row.expected);
    });
  });
}
