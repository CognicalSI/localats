import { serveChild } from "./child-process.js";
import { ToolError } from "./errors.js";
import { MAX_FILE_BYTES } from "./file-broker.js";
import { PARSER_LIMITS } from "./parser-supervisor.js";

serveChild(PARSER_LIMITS, async (bytes) => {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength > MAX_FILE_BYTES) throw new ToolError("FILE_LIMIT_EXCEEDED");
  const { extractDocument } = await import("@cognical/localats/ingest");
  return extractDocument(bytes);
});
