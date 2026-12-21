import type { AuditInput, AuditReportV1, Finding, Policy, Requirement } from "../types.js";
import type { ReaderBackend, ReaderInput } from "../runtime/backend.js";
import { ingest } from "../ingest/index.js";
import type { IngestOptions } from "../ingest/index.js";
import { normalizeText } from "../ingest/normalize.js";
import { parseTimeline } from "../structure/timeline.js";
import { decodeBio, headingLines, membershipIndexes, resolveRequirements } from "../structure/jd-resolver.js";
import type { BpeToken } from "../tokenizer/bpe-tokenizer.js";
import { planWindows } from "./windowing.js";
import { calibrate } from "./calibration.js";
import { mergePredictions, projectEvidence } from "./evidence.js";
import type { Prediction } from "./evidence.js";
import { tenureGuard } from "../guardrails/tenure-guard.js";
import { productionScopeRescue, skillGuard } from "../guardrails/skill-guard.js";
import { auditCopy, wordCount } from "../guardrails/copy-guard.js";
import { scoreCoverage } from "../guardrails/scorer.js";

export interface JobBatch { tokens: BpeToken[] }

export function planJobBatches(job: string, tokens: BpeToken[], limitInput: number): JobBatch[] {
  const limit = Math.max(1, limitInput);
  if (tokens.length <= limit) return [{ tokens }];
  const headingRanges = headingLines(job);
  interface Block { start: number; end: number; text: string; heading: boolean; tokens: BpeToken[] }
  const blocks: Array<Omit<Block, "tokens">> = [];
  let previous: Omit<Block, "tokens"> | undefined;
  let pendingBlank = false;
  for (const match of job.matchAll(/[^\r\n]*(?:\r?\n|$)/g)) {
    if (!match[0] || (match.index ?? 0) >= job.length || match.index === undefined) continue;
    const start = match.index;
    const end = start + match[0].length;
    const content = match[0].replace(/\r?\n$/, "");
    const text = content.trim();
    if (!text) {
      if (previous) previous.end = end;
      pendingBlank = true;
      continue;
    }
    const heading = headingRanges.some((range) => range.charStart < end && range.charEnd > start);
    const lowerStart = /^\p{Ll}/u.test(text);
    if (previous && !pendingBlank && lowerStart && !heading && !/[.!?]$/.test(previous.text)) {
      previous.end = end;
      previous.text = `${previous.text} ${text}`;
      pendingBlank = false;
      continue;
    }
    const block = { start: blocks.length ? start : 0, end, text, heading };
    blocks.push(block);
    previous = block;
    pendingBlank = false;
  }
  if (previous) previous.end = job.length;
  const withTokens: Block[] = blocks.map((block) => ({
    ...block, tokens: tokens.filter((token) => token.charStart >= block.start && token.charStart < block.end),
  })).filter((block) => block.tokens.length > 0);
  if (!withTokens.length) {
    const batches: JobBatch[] = [];
    for (let i = 0; i < tokens.length; i += limit) batches.push({ tokens: tokens.slice(i, i + limit) });
    return batches;
  }
  const batches: JobBatch[] = [];
  let current: BpeToken[] | undefined;
  let activeHeading: BpeToken[] = [];
  const flush = () => {
    if (current?.length) batches.push({ tokens: current });
    current = undefined;
  };
  const resolved = resolveRequirements(job);
  const priorityBlocks = withTokens.filter((block) => block.heading ||
    resolved.some((req) => block.start < req.charEnd && block.end > req.charStart));
  const selectedBlocks = priorityBlocks.length ? priorityBlocks : withTokens;
  for (const block of selectedBlocks) {
    if (block.heading && block.tokens.length <= limit) activeHeading = block.tokens;
    const prefix = block.heading ? [] : activeHeading;
    if (current && current.length + block.tokens.length <= limit) {
      current.push(...block.tokens);
      continue;
    }
    flush();
    if (block.tokens.length <= limit) {
      const usePrefix = prefix.length && prefix.length + block.tokens.length <= limit ? prefix : [];
      current = [...usePrefix, ...block.tokens];
      continue;
    }
    const usePrefix = prefix.length && prefix.length < limit ? prefix : [];
    const capacity = Math.max(1, limit - usePrefix.length);
    for (let offset = 0; offset < block.tokens.length; offset += capacity) {
      const chunk = block.tokens.slice(offset, offset + capacity);
      batches.push({ tokens: [...usePrefix, ...chunk] });
    }
  }
  flush();
  return batches.length ? batches : [{ tokens: tokens.slice(0, limit) }];
}

export async function audit(backend: ReaderBackend, input: AuditInput, policy?: Policy, options?: IngestOptions): Promise<AuditReportV1> {
  if (policy !== undefined && policy !== "strict" && policy !== "balanced") throw new Error("Unknown LocalATS scoring policy");
  const { evaluationDate, signal } = input;
  const job = normalizeText(input.jobDescription);
  signal?.throwIfAborted();
  const document = await ingest(input.resume, options, signal);
  const resume = normalizeText(document.text);
  const timeline = parseTimeline(resume, evaluationDate, document.pdfLayout === "scanned" || document.uncertainLayout);
  if (!job.trim() || !resume.trim()) throw new Error(document.warnings[0] ?? "Provide resume text and a job description");
  const tokenizer = backend.tokenizer;
  const allJobTokens = tokenizer.encodeWithOffsets(job);
  const resumeTokens = tokenizer.encodeWithOffsets(resume);
  const budget = Math.min(7999, backend.maxTokens);
  const jobLimit = Math.min(2048, Math.floor((budget * 35) / 100));
  const jobBatches = planJobBatches(job, allJobTokens, jobLimit);
  const maxJobTokens = Math.max(...jobBatches.map((batch) => batch.tokens.length), 0);
  const baseCapacity = budget - maxJobTokens - 3;
  const windowLimit = backend.windowMaxTokens && backend.windowMaxTokens > 0
    ? Math.min(baseCapacity, Math.floor(backend.windowMaxTokens)) : baseCapacity;
  const overlap = backend.windowOverlapTokens !== undefined && Number.isInteger(backend.windowOverlapTokens) && backend.windowOverlapTokens >= 0
    ? backend.windowOverlapTokens : 256;
  const windows = planWindows(resume, resumeTokens, windowLimit, overlap);
  if (!windows.length || !jobBatches.some((batch) => batch.tokens.length)) throw new Error("Both documents must contain model tokens");
  const documentDiagnostics: AuditReportV1["documentDiagnostics"] = {
    resumeWords: wordCount(resume), resumeTokens: resumeTokens.length,
    jdTokens: jobBatches.length === 1 ? jobBatches[0].tokens.length : maxJobTokens,
    windowCount: windows.length,
    ...(document.pdfLayout ? { pdfLayout: document.pdfLayout } : {}),
    ...(document.hiddenTextDetected ? { hiddenTextDetected: true } : {}),
    warnings: [...document.warnings],
  };
  if (document.hiddenTextDetected && !documentDiagnostics.warnings.includes("hidden_text_detected")) {
    documentDiagnostics.warnings.push("hidden_text_detected");
  }
  if (allJobTokens.length > jobLimit || jobBatches.length > 1) {
    documentDiagnostics.jdTrimmedFromTokens = allJobTokens.length;
    documentDiagnostics.warnings.push("jd_trimmed");
  }
  const prepare = (window: typeof windows[number], batchTokens: BpeToken[], specs: Requirement[]): ReaderInput => {
    const inputIds = [tokenizer.clsId, ...batchTokens.map(({ id }) => id), tokenizer.sepId,
      ...resumeTokens.slice(window.tokenStart, window.tokenEnd).map(({ id }) => id), tokenizer.sepId];
    const indexes = specs.map((req) => membershipIndexes(req, batchTokens));
    const membership = (indexes.length ? indexes : [[-1]]).map((row) => {
      const mask = Array<number>(inputIds.length).fill(0);
      for (const index of row) mask[index + 1] = 1 / row.length;
      return mask;
    });
    return { inputIds, resumeStart: batchTokens.length + 2, membership };
  };
  const run = async (request: ReaderInput) => {
    signal?.throwIfAborted();
    const output = await backend.score(request, signal);
    signal?.throwIfAborted();
    const n = request.inputIds.length;
    const r = request.membership.length;
    if (output.bio.length !== n || output.bio.some((row) => row.length !== 5 || !row.every(Number.isFinite)) ||
        output.support.length !== r || output.evidence.length !== r ||
        output.support.some((row) => row.length !== 4 || !row.every(Number.isFinite)) ||
        output.evidence.some((row) => row.length !== n || !row.every(Number.isFinite))) {
      throw new Error("Reader returned invalid BIO, support, or evidence logits");
    }
    return output;
  };
  const firstWindow = windows[0];
  let resolved: Requirement[];
  let specs: Requirement[];
  let omittedRequirements = 0;
  let omittedMandatoryCount = 0;
  const predictions: Prediction[][] = [];
  if (jobBatches.length === 1) {
    const batch = jobBatches[0];
    const jobTokens = batch.tokens;
    const inContext = (req: Requirement) => membershipIndexes(req, jobTokens).length > 0;
    // Score rule-resolved spans on the first pass. The exported BIO head is
    // independent of these masks, so identical spans can reuse the joint result.
    const initial = backend.independentBio ? resolveRequirements(job).filter(inContext) : [];
    const first = await run(prepare(firstWindow, jobTokens, initial));
    resolved = resolveRequirements(job, decodeBio(job, jobTokens, first.bio));
    specs = resolved.filter(inContext);
    omittedRequirements = resolved.length - specs.length;
    omittedMandatoryCount = resolved.filter((spec) => spec.necessity === "required" && !specs.includes(spec)).length;
    const reuseFirst = initial.length === specs.length && initial.every((req, i) =>
      req.charStart === specs[i].charStart && req.charEnd === specs[i].charEnd);
    if (specs.length !== resolved.length) documentDiagnostics.warnings.push("requirements_outside_model_context");
    if (!specs.length) documentDiagnostics.warnings.push("no_requirements_resolved");
    for (const _spec of specs) predictions.push([]);
    if (specs.length) for (const window of windows) {
      const result = window === firstWindow && reuseFirst ? first : await run(prepare(window, jobTokens, specs));
      const tokens = resumeTokens.slice(window.tokenStart, window.tokenEnd);
      for (const [r, row] of predictions.entries()) {
        row.push({ ...calibrate(result.support[r], backend.calibration),
          evidence: projectEvidence(resume, tokens, result.evidence[r].slice(jobTokens.length + 2, jobTokens.length + 2 + tokens.length)) });
      }
    }
  } else {
    const firstBatch = jobBatches[0];
    const ruleResolved = resolveRequirements(job);
    const initial = backend.independentBio
      ? ruleResolved.filter((req) => membershipIndexes(req, firstBatch.tokens).length > 0) : [];
    const first = await run(prepare(firstWindow, firstBatch.tokens, initial));
    resolved = resolveRequirements(job, decodeBio(job, firstBatch.tokens, first.bio));
    const scoredResolvedIndexes: number[] = [];
    const batchResolvedIndexes: number[][] = jobBatches.map(() => []);
    resolved.forEach((spec, index) => {
      const batchIndex = jobBatches.findIndex((batch) => membershipIndexes(spec, batch.tokens).length > 0);
      if (batchIndex >= 0) {
        scoredResolvedIndexes.push(index);
        batchResolvedIndexes[batchIndex].push(index);
      }
    });
    specs = scoredResolvedIndexes.map((index) => resolved[index]);
    const scorePositions = new Map<number, number>();
    scoredResolvedIndexes.forEach((resolvedIndex, position) => scorePositions.set(resolvedIndex, position));
    if (specs.length !== resolved.length) documentDiagnostics.warnings.push("requirements_outside_model_context");
    if (!specs.length) documentDiagnostics.warnings.push("no_requirements_resolved");
    for (const _spec of specs) predictions.push([]);
    for (const [batchIndex, resolvedIndexes] of batchResolvedIndexes.entries()) {
      if (!resolvedIndexes.length) continue;
      const batch = jobBatches[batchIndex];
      const batchSpecs = resolvedIndexes.map((index) => resolved[index]);
      for (const window of windows) {
        const result = await run(prepare(window, batch.tokens, batchSpecs));
        const tokens = resumeTokens.slice(window.tokenStart, window.tokenEnd);
        const resumeStart = batch.tokens.length + 2;
        for (const [localIndex, resolvedIndex] of resolvedIndexes.entries()) {
          const position = scorePositions.get(resolvedIndex)!;
          predictions[position].push({ ...calibrate(result.support[localIndex], backend.calibration),
            evidence: projectEvidence(resume, tokens, result.evidence[localIndex].slice(resumeStart, resumeStart + tokens.length)) });
        }
      }
    }
    const scoredSet = new Set(scoredResolvedIndexes);
    omittedRequirements = resolved.length - specs.length;
    omittedMandatoryCount = resolved.filter((spec, index) => !scoredSet.has(index) && spec.necessity === "required").length;
  }
  const scoredCount = specs.length;
  documentDiagnostics.scoredRequirements = scoredCount;
  documentDiagnostics.omittedRequirements = omittedRequirements;
  documentDiagnostics.omittedMandatoryCount = omittedMandatoryCount;
  documentDiagnostics.coverageComplete = omittedRequirements === 0;
  const skills = specs.map(({ quote }) => skillGuard(quote, resume));
  const findings: Finding[] = specs.map(({ reqId, quote, necessity }, i) => {
    const { subSkills, denials, rules } = skills[i];
    const neural = mergePredictions(predictions[i], subSkills.map(({ id }) => id));
    const tenure = tenureGuard(neural.label, quote, timeline, {
      resume, requiredSkillIds: subSkills.map(({ id }) => id), denied: denials.length > 0,
    });
    const rulesApplied = tenure.rule ? [tenure.rule, ...rules] : [...rules];
    let label = tenure.label;
    if (label === "supported" && rulesApplied.includes("non_production_scope_cap")) label = "partial";
    if (denials.length) label = "contradicted";
    if (denials.length) rulesApplied.push("explicit_skill_denial");
    if (label === "partial" && predictions[i].length > 1 && !denials.length &&
        !rulesApplied.some((rule) => rule.startsWith("tenure_")) && productionScopeRescue(quote, resume)) {
      label = "supported";
      rulesApplied.push("production_scope_rescue");
    }
    return { ...neural, reqId, text: quote, necessity, label, subSkills, ...(tenure.duration ? { duration: tenure.duration } : {}),
      evidenceSpans: denials.length ? denials : neural.evidenceSpans,
      trace: { neuralLabel: neural.label, rulesApplied, finalLabel: label } };
  });
  const copyAudit = auditCopy(resume, job, specs, findings);
  for (const finding of findings) {
    if (!copyAudit.flaggedRequirementIds.includes(finding.reqId)) continue;
    finding.label = finding.trace.finalLabel = "partial";
    finding.trace.rulesApplied.push("jd_copy_cap");
  }
  const score = scoreCoverage(findings, policy, {
    coverageComplete: documentDiagnostics.coverageComplete,
    omittedMandatoryCount,
  });
  return { schemaVersion: "localats.audit.v1", model: backend.getInfo(), evaluationDate, documentDiagnostics,
    timeline, copyAudit, score, findings };
}
