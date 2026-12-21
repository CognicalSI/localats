import { z } from "zod";
import { MAX_BATCH_FILES, MAX_JD_CHARS, MAX_RESUME_CHARS } from "./file-broker.js";
import { ToolError } from "./errors.js";

const path = z.string().min(1).max(4096);
const slug = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$(?!\s)/);
const job = {
  job_description: z.string().min(1).max(MAX_JD_CHARS).optional(),
  job_path: path.optional(),
  language: z.union([z.string().regex(/^[a-z]{2}$(?!\s)/), z.literal("auto")]).optional(),
  segment: slug.optional(),
  model: slug.optional(),
  allow_fallback: z.boolean().optional().default(false),
  evaluation_date: z.iso.date().refine((value) => !value.startsWith("0000-"))
    .meta({ pattern: "^(?!0000-)[0-9]{4}-[0-9]{2}-[0-9]{2}$" }).optional(),
  policy: z.enum(["strict", "balanced"]).optional(),
};

const audit = z.strictObject({
  ...job,
  resume_text: z.string().min(1).max(MAX_RESUME_CHARS).optional(),
  resume_path: path.optional(),
  include_quotes: z.boolean().optional().default(false),
});
const triage = z.strictObject({
  ...job,
  resume_dir: path.optional(),
  resume_paths: z.array(path).min(1).max(MAX_BATCH_FILES).optional(),
  top_k: z.int().min(1).max(MAX_BATCH_FILES).optional(),
  summary_only: z.boolean().optional().default(true),
  redact_pii: z.boolean().optional().default(true),
});
const extract = z.strictObject({
  file_path: path,
  diagnostics_only: z.boolean().optional().default(false),
});
const status = z.strictObject({});

const jobSources = ["job_description", "job_path"] as const;
const auditSources = [["resume_text", "resume_path"], jobSources] as const;
const triageSources = [["resume_dir", "resume_paths"], jobSources] as const;

type SourcePairs = readonly (readonly [string, string])[];

function parse<Schema extends z.ZodType>(schema: Schema, input: unknown, exclusive: SourcePairs = []): z.output<Schema> {
  const result = schema.safeParse(input);
  if (!result.success) throw new ToolError("PARSE_FAILED");
  const data = result.data as Record<string, unknown>;
  if (exclusive.some(([a, b]) => (data[a] === undefined) === (data[b] === undefined))) throw new ToolError("PARSE_FAILED");
  return result.data;
}

export type AuditInput = z.input<typeof audit>;
export type BatchTriageInput = z.input<typeof triage>;
export type ExtractInput = z.input<typeof extract>;

export const parseAudit = (input: AuditInput) => parse(audit, input, auditSources);
export function parseTriage(input: BatchTriageInput) {
  if (Array.isArray(input?.resume_paths) && input.resume_paths.length > MAX_BATCH_FILES) throw new ToolError("BATCH_LIMIT_EXCEEDED");
  return parse(triage, input, triageSources);
}
export const parseExtract = (input: ExtractInput) => parse(extract, input);
export const parseStatus = (input: unknown) => parse(status, input);

function describe(schema: z.ZodType, exclusive: SourcePairs = []) {
  const { $schema: _dialect, ...inputSchema } = z.toJSONSchema(schema, { io: "input" });
  return {
    ...inputSchema,
    type: "object" as const,
    additionalProperties: false,
    ...(exclusive.length > 0 && { allOf: exclusive.map((pair) =>
      ({ oneOf: pair.map((source) => ({ required: [source] })) })) }),
  };
}

export const TOOL_INPUT_SCHEMAS = {
  audit_resume: describe(audit, auditSources),
  batch_triage: describe(triage, triageSources),
  extract_document: describe(extract),
  model_status: describe(status),
};
