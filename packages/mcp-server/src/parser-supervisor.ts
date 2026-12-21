import type { ExtractedDocument } from "@cognical/localats";
import { IsolatedChild } from "./child-process.js";
import { ToolError } from "./errors.js";
import { MAX_FILE_BYTES } from "./file-broker.js";

export const PARSER_LIMITS = Object.freeze({
  requestBytes: MAX_FILE_BYTES + 4096,
  responseBytes: 32 * 1024 * 1024,
  timeoutMs: 15_000,
  failureCode: "PARSE_FAILED",
} as const);

export class DocumentParserSupervisor {
  private readonly child: IsolatedChild;

  constructor({ timeoutMs = PARSER_LIMITS.timeoutMs, worker = new URL("./parser-worker.js", import.meta.url) }:
    { timeoutMs?: number; worker?: URL } = {}) {
    this.child = new IsolatedChild(worker, { ...PARSER_LIMITS, timeoutMs });
  }

  get streamCounts() { return this.child.streamCounts; }

  extract(bytes: Uint8Array, signal?: AbortSignal): Promise<ExtractedDocument> {
    if (!(bytes instanceof Uint8Array) || bytes.byteLength > MAX_FILE_BYTES) {
      return Promise.reject(new ToolError("FILE_LIMIT_EXCEEDED"));
    }
    return this.child.run<ExtractedDocument>(Uint8Array.from(bytes), signal);
  }

  dispose() { return this.child.dispose(); }
}
