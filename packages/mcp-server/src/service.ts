import { createHash } from "node:crypto";
import { serialize } from "node:v8";
import { normalizeText } from "@cognical/localats";
import type { AuditReportV1, PreparedDocument } from "@cognical/localats";
import { assessLanguage, DEFAULT_PACK_CATALOG, resolveModelPack } from "@cognical/localats/catalog";
import type { AvailablePack, PackCatalog, ResolveModelPackInput, RoutingDecision } from "@cognical/localats/catalog";
import type { OperatorConfig } from "./config.js";
import { projectAuditFull, projectAuditSummary, projectExtractResult, projectRouting, projectTriageRow } from "./disclosure.js";
import { safeError, ToolError } from "./errors.js";
import { MAX_BATCH_FILES, MAX_JD_CHARS, MAX_RESUME_CHARS, SafeFileReader } from "./file-broker.js";
import { LocalAtsEngine } from "./inference-supervisor.js";
import type { ScoringInput } from "./inference-supervisor.js";
import { ModelPackStore } from "./pack-store.js";
import { DocumentParserSupervisor } from "./parser-supervisor.js";
import { parseAudit, parseExtract, parseTriage } from "./tool-input.js";
import type { AuditInput, BatchTriageInput, ExtractInput } from "./tool-input.js";

const MAX_READY_BYTES = 1024 * 1024;

type Selectors = Pick<ResolveModelPackInput, "language" | "segment" | "model" | "allow_fallback">;
type Candidate = ReturnType<typeof projectTriageRow>;
type CandidateError = { candidateId: string; error: ReturnType<ToolError["toJSON"]> };
type PreparedResume = string | PreparedDocument;

export function requirementFingerprint(report: Pick<AuditReportV1, "findings" | "documentDiagnostics">): string {
  const basis = report.findings.map(({ text, necessity }) => [normalizeText(text), necessity]);
  return createHash("sha256").update(JSON.stringify([basis, report.documentDiagnostics.coverageComplete === true])).digest("hex");
}

function rankingOrder(a: Candidate, b: Candidate) {
  const strong = (row: Candidate) => Number(row.score.verdict === "Strong Match");
  return strong(b) - strong(a) || b.score.matchScore - a.score.matchScore
    || b.score.requiredSupported - a.score.requiredSupported
    || a.score.mandatoryGaps - b.score.mandatoryGaps || a.candidateId.localeCompare(b.candidateId);
}

export function compareCandidates(rows: readonly Candidate[], topK = MAX_BATCH_FILES) {
  const warning = !rows.length ? "NO_SCORED_CANDIDATES"
    : rows.some(({ score }) => !score.coverageComplete) ? "INCOMPLETE_COVERAGE"
    : rows.some(({ requirementFingerprint: key }) => key !== rows[0].requirementFingerprint)
      ? "REQUIREMENT_FINGERPRINT_MISMATCH" : undefined;
  return {
    comparable: warning === undefined, rankingSuppressed: warning !== undefined,
    ...(warning && { comparabilityWarning: warning }),
    candidates: [...rows].sort(warning ? (a, b) => a.candidateId.localeCompare(b.candidateId) : rankingOrder).slice(0, topK),
  };
}

function route(catalog: PackCatalog, input: Selectors, jdText: string, resumeText?: string) {
  const result = resolveModelPack({
    language: input.language, segment: input.segment, model: input.model, allow_fallback: input.allow_fallback,
    jdText, resumeText, runtime: "node-cpu", catalog,
  });
  if (!result.ok) throw new ToolError(result.error.code, false, result.error);
  return result;
}

function validateCandidateLanguage(text: string, pack: AvailablePack, routing: RoutingDecision, language = "auto") {
  const assessment = assessLanguage(text);
  const effective = language === "auto" ? assessment.primary
    : assessment.confidence >= 0.85 ? assessment.primary : language;
  if (effective === "unknown") throw new ToolError("LANGUAGE_UNCERTAIN", false, { supportedLanguages: pack.languages });
  if (!pack.capabilities.languagePairs.some(({ job, resume }) => job === routing.effectiveJobLanguage && resume === effective)) {
    throw new ToolError("UNSUPPORTED_LANGUAGE_PAIR", false, { supportedLanguages: pack.languages });
  }
}

function textOf(document: PreparedResume): string { return typeof document === "string" ? document : document.text; }

function validateText(text: string, limit: number) {
  if (!text.trim()) throw new ToolError("PARSE_FAILED");
  if (text.length > limit) throw new ToolError("FILE_LIMIT_EXCEEDED");
}

function checkCancelled(signal?: AbortSignal) {
  if (signal?.aborted) throw new ToolError("CANCELLED");
}

function todayUtc() { return new Date().toISOString().slice(0, 10); }

/** The four tools share one strictly read-only model store and one inference session. */
export class LocalAtsService {
  private readonly operator: OperatorConfig;
  private readonly catalog: PackCatalog;
  private readonly files: SafeFileReader;
  private readonly parser: DocumentParserSupervisor;
  private readonly store: ModelPackStore;
  private readonly engine: LocalAtsEngine;

  constructor(operator: OperatorConfig, {
    catalog = DEFAULT_PACK_CATALOG, parser = new DocumentParserSupervisor(), engine,
  }: { catalog?: PackCatalog; parser?: DocumentParserSupervisor; engine?: LocalAtsEngine } = {}) {
    this.operator = { ...operator, offline: true };
    this.catalog = structuredClone(catalog);
    this.files = new SafeFileReader(operator);
    this.parser = parser;
    this.store = new ModelPackStore(this.operator, { catalog: this.catalog });
    this.engine = engine ?? new LocalAtsEngine(this.operator, { catalog: this.catalog });
  }

  private async score(packId: string, input: ScoringInput, signal?: AbortSignal) {
    try {
      return await this.engine.audit(packId, input, signal);
    } catch (error) {
      const failure = safeError(error, "MODEL_INTEGRITY_FAILED");
      if (failure.code === "MODEL_NOT_INSTALLED") {
        throw new ToolError("MODEL_NOT_INSTALLED", false, { action: `Run: localats model install ${packId}` });
      }
      throw failure;
    }
  }

  private async loadDocument(path: string, signal?: AbortSignal) {
    const { bytes, filename } = await this.files.readFile(path, signal);
    return { document: await this.parser.extract(bytes, signal), filename };
  }

  private async readSource(text: string | undefined, path: string | undefined, limit: number, signal?: AbortSignal) {
    const source = text ?? (await this.loadDocument(path!, signal)).document.prepared;
    validateText(textOf(source), limit);
    return source;
  }

  async auditResume(input: AuditInput, signal?: AbortSignal) {
    checkCancelled(signal);
    const args = parseAudit(input);
    if (args.include_quotes && !this.operator.allowDocumentText) throw new ToolError("DISCLOSURE_DENIED");
    const evaluationDate = args.evaluation_date ?? todayUtc();
    const jobDescription = textOf(await this.readSource(args.job_description, args.job_path, MAX_JD_CHARS, signal));
    const resume = await this.readSource(args.resume_text, args.resume_path, MAX_RESUME_CHARS, signal);
    const { pack, routing } = route(this.catalog, args, jobDescription, textOf(resume));
    const report = await this.score(pack.id, { resume, jobDescription, evaluationDate, policy: args.policy ?? "strict" }, signal);
    const session = this.store.expectedIdentity(pack.id);
    return args.include_quotes ? projectAuditFull(report, routing, session, this.operator, args)
      : projectAuditSummary(report, routing, session);
  }

  private async prepareCandidate(path: string, candidateId: string, pack: AvailablePack, routing: RoutingDecision,
    language: string | undefined, signal: AbortSignal) {
    try {
      const { document, filename } = await this.loadDocument(path, signal);
      const { prepared } = document;
      validateText(prepared.text, MAX_RESUME_CHARS);
      if (serialize(prepared).byteLength > MAX_READY_BYTES) throw new ToolError("FILE_LIMIT_EXCEEDED");
      validateCandidateLanguage(prepared.text, pack, routing, language);
      return { candidateId, filename, prepared };
    } catch (error) {
      return { candidateId, error: safeError(error, "PARSE_FAILED").toJSON() };
    }
  }

  async batchTriage(input: BatchTriageInput, signal?: AbortSignal, onProgress?: (completed: number, total: number) => void) {
    checkCancelled(signal);
    const args = parseTriage(input);
    if ((!args.summary_only || !args.redact_pii) && !this.operator.allowDocumentText) throw new ToolError("DISCLOSURE_DENIED");
    const evaluationDate = args.evaluation_date ?? todayUtc();
    const jobDescription = textOf(await this.readSource(args.job_description, args.job_path, MAX_JD_CHARS, signal));
    const { pack, routing } = route(this.catalog, args, jobDescription);
    const paths = args.resume_paths ?? await this.files.scanDirectory(args.resume_dir!, signal);
    const controller = new AbortController();
    const batchSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    const rows: Candidate[] = [];
    const errors: CandidateError[] = [];
    const next = (index: number) => index >= paths.length ? undefined
      : this.prepareCandidate(paths[index], `cand_${String(index + 1).padStart(3, "0")}`, pack, routing, args.language, batchSignal);
    // Keep one bounded prepared candidate ahead of the scorer. The array only
    // contains input path references. Each path is authorized before reading,
    // and the results retain no raw text.
    let pending = next(0);
    try {
      for (let index = 0; pending; index++) {
        const candidate = await pending;
        checkCancelled(batchSignal);
        pending = next(index + 1);
        if (candidate.error) {
          errors.push({ candidateId: candidate.candidateId, error: candidate.error });
        } else {
          const { prepared: resume, filename, candidateId } = candidate;
          const report = await this.score(pack.id, { resume, jobDescription, evaluationDate, policy: args.policy ?? "strict" }, batchSignal);
          rows.push(projectTriageRow(report, {
            candidateId, filename, requirementFingerprint: requirementFingerprint(report),
          }, this.operator, args));
        }
        onProgress?.(index + 1, paths.length);
      }
    } finally {
      controller.abort();
      await pending;
    }
    return {
      schemaVersion: "localats.tool.triage.v1" as const, ...compareCandidates(rows, args.top_k),
      routing: projectRouting(routing), privacyApplied: !(this.operator.allowDocumentText && !args.summary_only && !args.redact_pii),
      errors,
    };
  }

  async extractDocument(input: ExtractInput, signal?: AbortSignal) {
    checkCancelled(signal);
    const args = parseExtract(input);
    if (!args.diagnostics_only && !this.operator.allowDocumentText) throw new ToolError("DISCLOSURE_DENIED");
    const { document } = await this.loadDocument(args.file_path, signal);
    return projectExtractResult(document, this.operator, args);
  }

  async modelStatus(signal?: AbortSignal) {
    checkCancelled(signal);
    const status = await this.store.inspect(signal);
    checkCancelled(signal);
    return { ...status, activeSession: this.engine.activeSession };
  }

  async dispose() {
    await Promise.all([this.parser.dispose(), this.engine.dispose()]);
  }
}
