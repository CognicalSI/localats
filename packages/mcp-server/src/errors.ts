const messages = {
  MODEL_NOT_READY: "The model is unavailable.",
  MODEL_NOT_INSTALLED: "Install the model pack before running an audit.",
  MODEL_INTEGRITY_FAILED: "The model pack could not be verified.",
  UNSUPPORTED_LANGUAGE: "The language is unsupported.",
  UNSUPPORTED_LANGUAGE_PAIR: "The language pair is unsupported.",
  LANGUAGE_UNCERTAIN: "The document language could not be determined.",
  UNSUPPORTED_SEGMENT: "The segment is unsupported.",
  SEGMENT_UNCERTAIN: "The job segment could not be determined.",
  UNSUPPORTED_MODEL: "The selected model is unavailable for this runtime.",
  UNSUPPORTED_PIPELINE: "The selected pipeline is unavailable.",
  ACCESS_DENIED: "The requested operation is outside the granted access.",
  DISCLOSURE_DENIED: "The operator has not authorized document text disclosure.",
  FILE_LIMIT_EXCEEDED: "The file exceeds the permitted size.",
  BATCH_LIMIT_EXCEEDED: "The request exceeds the file count or directory scan limit.",
  PARSE_FAILED: "The document could not be processed.",
  CONFLICT_HUMAN_WORK: "The active document has unsaved changes.",
  TIMEOUT: "The operation exceeded its time limit.",
  CANCELLED: "The operation was cancelled.",
  QUEUE_SATURATED: "An operation is already using the requested resource.",
} as const;

export type ToolErrorCode = keyof typeof messages;

interface ToolErrorDetails {
  readonly action?: string;
  readonly downloadBytes?: number;
  readonly supportedLanguages?: readonly string[];
  readonly supportedSegments?: readonly string[];
  readonly availableModels?: readonly string[];
}

function identifiers(values: readonly string[] | undefined, pattern: RegExp) {
  return values === undefined ? undefined : [...new Set(values.filter((value) =>
    typeof value === "string" && value.length <= 128 && pattern.test(value)))].slice(0, 100);
}

function sanitizeDetails({ action, downloadBytes, supportedLanguages, supportedSegments, availableModels }: ToolErrorDetails) {
  // Preserve known remediation commands only. Free-form strings could expose
  // paths or document text from a lower-level exception.
  const permittedAction = action !== undefined && action.length <= 256
    && (action === "Open Model and select Download pack."
      || /^Run: localats model install localats-v1-[a-z0-9]+(?:-[a-z0-9]+)*$(?!\s)/.test(action));
  return {
    ...(permittedAction && { action }),
    ...(downloadBytes !== undefined && Number.isSafeInteger(downloadBytes) && downloadBytes > 0 && { downloadBytes }),
    ...(supportedLanguages !== undefined && { supportedLanguages: identifiers(supportedLanguages, /^[a-z]{2}$(?!\s)/) }),
    ...(supportedSegments !== undefined && { supportedSegments: identifiers(supportedSegments, /^[a-z0-9]+(?:-[a-z0-9]+)*$(?!\s)/) }),
    ...(availableModels !== undefined && { availableModels: identifiers(availableModels, /^localats-v1-[a-z0-9]+(?:-[a-z0-9]+)*$(?!\s)/) }),
  };
}

export class ToolError extends Error {
  private readonly details: ReturnType<typeof sanitizeDetails>;

  constructor(readonly code: ToolErrorCode, readonly retryable = false, details: ToolErrorDetails = {}) {
    super(messages[code]);
    this.name = "ToolError";
    this.details = sanitizeDetails(details);
  }

  toJSON() {
    return { schemaVersion: "localats.tool.error.v1" as const, code: this.code,
      message: messages[this.code], retryable: this.retryable, ...structuredClone(this.details) };
  }
}

export function isToolErrorCode(value: unknown): value is ToolErrorCode {
  return typeof value === "string" && Object.hasOwn(messages, value);
}

export function safeError(error: unknown, fallback: ToolErrorCode) {
  return error instanceof ToolError ? error : new ToolError(fallback);
}
