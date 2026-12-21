import { validateManifest } from "../runtime/pack-store.js";
import { DEFAULT_PACK_CATALOG, SUPPORTED_PIPELINES } from "./default-catalog.js";
import type { AvailablePack, CatalogEntry, PackCatalog, PackRuntime } from "./default-catalog.js";
import data from "./router-data.json" with { type: "json" };

export const ROUTER_VERSION = data.routerVersion;
export interface LanguageAssessment {
  readonly primary: string;
  readonly detected: readonly string[];
  readonly mixed: boolean;
  readonly confidence: number;
}
export interface SegmentAssessment { readonly primary: string; readonly confidence: number }
export interface ResolveModelPackInput {
  jdText: string;
  resumeText?: string | null;
  language?: string;
  segment?: string;
  model?: string;
  allow_fallback?: boolean;
  runtime: Exclude<PackRuntime, "python-torch">;
  catalog?: PackCatalog;
  supportedPipelines?: Iterable<string>;
}
type RoutingCode = "UNSUPPORTED_LANGUAGE" | "UNSUPPORTED_LANGUAGE_PAIR" | "LANGUAGE_UNCERTAIN"
  | "UNSUPPORTED_SEGMENT" | "SEGMENT_UNCERTAIN" | "UNSUPPORTED_MODEL" | "UNSUPPORTED_PIPELINE";
export interface RoutingDecision {
  routerVersion: string;
  jobLanguage: LanguageAssessment;
  resumeLanguage?: LanguageAssessment;
  jobSegment: SegmentAssessment;
  effectiveJobLanguage: string;
  effectiveResumeLanguage?: string;
  targetSegment: string;
  fallbackUsed: boolean;
  warning?: string;
}

const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const sortedUnique = (values: string[]) => [...new Set(values)].sort(compare);
const slug = /^[a-z0-9]+(?:-[a-z0-9]+)*$(?!\s)/;
const languageCode = /^[a-z]{2}$(?!\s)/;
const words = (text: string) => text.normalize("NFKC").toLowerCase().match(/[a-z\u00c0-\u024f]+/g) ?? [];

export function assessLanguage(text: string): LanguageAssessment {
  const tokens = words(text);
  const distinct = new Set(tokens);
  const phrases = new Set(tokens.slice(1).map((word, index) => tokens[index] + " " + word));
  for (let i = 2; i < tokens.length; i++) phrases.add(tokens.slice(i - 2, i + 1).join(" "));
  const rankings = Object.entries(data.languages).map(([code, markers]) => ({
    code, score: markers.words.split(" ").filter((word) => distinct.has(word)).length
      + markers.phrases.filter((phrase) => phrases.has(phrase)).length * 2,
  })).sort((a, b) => b.score - a.score || compare(a.code, b.code));
  const [first, second] = rankings;
  const detected = rankings.filter(({ score }) => score >= data.languageEvidenceFloor
    && score * 2 >= first.score).map(({ code }) => code);
  const confidence = !first.score ? 0 : Math.min(1, first.score / data.languageEvidenceTarget)
    * first.score / (first.score + second.score);
  return { primary: confidence >= data.languageThreshold ? first.code : "unknown",
    detected, mixed: detected.length > 1, confidence };
}

export function assessSegment(text: string): SegmentAssessment {
  const distinct = new Set(words(text));
  const ranked = Object.entries(data.segments).map(([segment, markers]) => ({
    segment, score: new Set(markers.split(" ").filter((word) => distinct.has(word))).size,
  })).sort((a, b) => b.score - a.score || compare(a.segment, b.segment));
  const [first, second] = ranked;
  const confidence = !first.score ? 0 : Math.min(1, first.score / data.segmentEvidenceTarget)
    * first.score / (first.score + second.score);
  return { primary: confidence >= data.segmentThreshold ? first.segment : "unknown", confidence };
}

/** Enforce descriptor identity and the cross-field constraints that JSON Schema cannot express. */
export function validatePackCatalog(catalog: PackCatalog): void {
  const ids = new Set<string>();
  for (const pack of catalog) {
    if (typeof pack.id !== "string" || !slug.test(pack.id) || ids.has(pack.id) || !Number.isSafeInteger(pack.priority)
      || !pack.languages.length || !pack.languages.every((code) => languageCode.test(code))
      || !pack.segments.length || !pack.segments.every((segment) => slug.test(segment))
      || !["planned", "available"].includes(pack.status)) throw new Error("Invalid pack descriptor");
    ids.add(pack.id);
    if (pack.status === "planned") {
      if (Object.keys(pack).some((key) => !["status", "id", "languages", "segments", "tier", "priority"].includes(key))) {
        throw new Error("Planned packs cannot contain executable assets");
      }
      continue;
    }
    const manifest = validateManifest(pack.manifest);
    const { executionProfile: profile, capabilities } = pack;
    if (manifest.id !== pack.id || manifest.version !== pack.version || !manifest.tokenizerSha256
      || !Number.isSafeInteger(pack.tokenizerBytes) || pack.tokenizerBytes < 1
      || !Number.isInteger(profile.maxTokens) || profile.maxTokens < 8 || profile.maxTokens > manifest.maxTokens
      || !Number.isInteger(profile.windowMaxTokens) || profile.windowMaxTokens < 8 || profile.windowMaxTokens > profile.maxTokens
      || !Number.isInteger(profile.windowOverlapTokens) || profile.windowOverlapTokens < 0
      || profile.windowOverlapTokens >= profile.windowMaxTokens
      || !slug.test(profile.id) || !["strict", "balanced"].includes(profile.policy)
      || !capabilities.runtimes.length || !capabilities.runtimes.every((runtime) =>
        ["browser-wasm", "node-cpu", "python-onnx", "python-torch"].includes(runtime)
          && (runtime === "python-torch") === manifest.filename.endsWith(".safetensors"))
      || !capabilities.languagePairs.length || !capabilities.languagePairs.every(({ job, resume }) =>
        pack.languages.includes(job) && pack.languages.includes(resume))) throw new Error("Invalid available pack binding");
  }
}

function supported(pool: readonly CatalogEntry[]) {
  return {
    supportedLanguages: sortedUnique(pool.flatMap((p) => [...p.languages])),
    supportedSegments: sortedUnique(pool.flatMap((p) => [...p.segments])),
    availableModels: sortedUnique(pool.filter((p) => p.status === "available").map((p) => p.id)),
  };
}

export function resolveModelPack(input: ResolveModelPackInput) {
  const { jdText, resumeText, language = "auto", segment = "auto", model = "auto", allow_fallback = false,
    runtime, catalog = DEFAULT_PACK_CATALOG, supportedPipelines = SUPPORTED_PIPELINES } = input;
  if (typeof jdText !== "string" || (resumeText != null && typeof resumeText !== "string")) {
    throw new TypeError("JD and resume text must be strings");
  }
  validatePackCatalog(catalog);
  const available = catalog.filter((p): p is AvailablePack => p.status === "available");
  const fail = (code: RoutingCode, message: string, pool: readonly CatalogEntry[] = available) =>
    ({ ok: false as const, error: { code, message, ...supported(pool) } });
  if (typeof language !== "string" || language !== "auto" && !languageCode.test(language))
    return fail("UNSUPPORTED_LANGUAGE", "Choose a two-letter language code or auto.");
  if (typeof segment !== "string" || !slug.test(segment))
    return fail("UNSUPPORTED_SEGMENT", "Choose a segment ID or auto.");
  if (typeof model !== "string" || !slug.test(model) || typeof allow_fallback !== "boolean"
    || !["node-cpu", "browser-wasm", "python-onnx"].includes(runtime))
    return fail("UNSUPPORTED_MODEL", "Choose a valid model and runtime, and a boolean allow_fallback.");

  const eligibleRuntime = available.filter((pack) => pack.capabilities.runtimes.includes(runtime));
  const qualifiedPipelines = new Set(supportedPipelines);
  const supportsPipeline = ({ capabilities: { pipeline } }: AvailablePack) =>
    qualifiedPipelines.has(pipeline.pipelineId)
      && (pipeline.pipelineId !== "tech-en-v1" || pipeline.rulesetVersion === "1.1.3");
  let candidates = eligibleRuntime.filter(supportsPipeline);
  if (model !== "auto") {
    const pinned = eligibleRuntime.find((pack) => pack.id === model);
    if (!pinned) return fail("UNSUPPORTED_MODEL", "The requested model is unavailable for this runtime.", candidates);
    if (!supportsPipeline(pinned)) return fail("UNSUPPORTED_PIPELINE", "The model's pipeline is unqualified.", candidates);
    candidates = [pinned];
  }
  if (!candidates.length) return eligibleRuntime.length
    ? fail("UNSUPPORTED_PIPELINE", "No qualified pipeline is available for this runtime.", candidates)
    : fail("UNSUPPORTED_MODEL", "No executable pack is available for this runtime.", candidates);

  const jobLanguage = assessLanguage(jdText);
  const resumeLanguage = resumeText == null ? undefined : assessLanguage(resumeText);
  const assessments = resumeLanguage ? [jobLanguage, resumeLanguage] : [jobLanguage];
  if (language === "auto" && assessments.some(({ primary }) => primary === "unknown"))
    return fail("LANGUAGE_UNCERTAIN", "Select a language or provide fuller prose.", candidates);
  if (language !== "auto" && assessments.some(({ primary, confidence }) =>
    primary !== language && confidence >= data.conflictThreshold))
    return fail("UNSUPPORTED_LANGUAGE", "The selected language conflicts with the detected prose.", candidates);
  const effectiveJobLanguage = language === "auto" ? jobLanguage.primary : language;
  const effectiveResumeLanguage = resumeLanguage ? language === "auto" ? resumeLanguage.primary : language : undefined;
  const languageMatches = candidates.filter((p) => p.capabilities.languagePairs.some(({ job, resume }) =>
    job === effectiveJobLanguage && (effectiveResumeLanguage === undefined || resume === effectiveResumeLanguage)));
  if (!languageMatches.length) {
    const knownLanguage = candidates.some((pack) => pack.languages.includes(effectiveJobLanguage));
    if (effectiveResumeLanguage !== undefined && (effectiveJobLanguage !== effectiveResumeLanguage || knownLanguage)) {
      return fail("UNSUPPORTED_LANGUAGE_PAIR", "The job and resume language pair is unqualified.", candidates);
    }
    return fail("UNSUPPORTED_LANGUAGE", "The requested language is unqualified.", candidates);
  }

  const jobSegment = assessSegment(jdText);
  const targetSegment = segment === "auto" ? jobSegment.primary : segment;
  if (targetSegment === "unknown" && segment === "auto" && !allow_fallback)
    return fail("SEGMENT_UNCERTAIN", "Select a segment or explicitly allow exploratory segment fallback.", languageMatches);
  const exactMatches = targetSegment === "unknown" && segment === "auto" ? []
    : languageMatches.filter((pack) => pack.segments.includes(targetSegment));
  if (!exactMatches.length && !allow_fallback)
    return fail("UNSUPPORTED_SEGMENT", "The segment is unsupported. Enable allow_fallback for exploratory scoring.", languageMatches);
  const fallbackUsed = !exactMatches.length;
  const pack = (fallbackUsed ? languageMatches : exactMatches)
    .sort((a, b) => b.priority - a.priority || compare(a.id, b.id))[0];
  const routing: RoutingDecision = {
    routerVersion: ROUTER_VERSION, jobLanguage, ...(resumeLanguage && { resumeLanguage }), jobSegment,
    effectiveJobLanguage, ...(effectiveResumeLanguage && { effectiveResumeLanguage }), targetSegment, fallbackUsed,
    ...(fallbackUsed && { warning: "This model is unbenchmarked outside its specialty." }),
  };
  return { ok: true as const, pack, routing };
}
