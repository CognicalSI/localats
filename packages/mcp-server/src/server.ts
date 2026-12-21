import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { safeError, ToolError } from "./errors.js";
import type { LocalAtsService } from "./service.js";
import { parseStatus, TOOL_INPUT_SCHEMAS } from "./tool-input.js";
import type { AuditInput, BatchTriageInput, ExtractInput } from "./tool-input.js";

export const MAX_IN_FLIGHT_REQUESTS = 3;
const annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

const descriptions = {
  audit_resume: "Compare a resume with a job description using an installed model. Returns coverage by default.",
  batch_triage: "Compare resumes against one job description. Suppresses ranking when coverage or requirements differ.",
  extract_document: "Inspect or extract a local document within the folders granted by the operator.",
  model_status: "Check verified, installed models and the active local inference session.",
};

type ToolName = keyof typeof descriptions;
const tools = (Object.keys(descriptions) as ToolName[]).map((name) =>
  ({ name, description: descriptions[name], inputSchema: TOOL_INPUT_SCHEMAS[name], annotations }));

function toolResult(payload: Record<string, unknown>, isError = false): CallToolResult {
  return {
    structuredContent: payload, content: [{ type: "text", text: JSON.stringify(payload) }],
    ...(isError && { isError: true }),
  };
}

export function createLocalAtsServer(getService: () => Promise<LocalAtsService>) {
  const server = new McpServer({ name: "localats-mcp", version: "1.1.3" }, { capabilities: { tools: {} } });
  let inFlight = 0;

  // Use the SDK request handlers so validation failures also use the exact
  // tool-error envelope and never echo invalid argument values.
  server.server.setRequestHandler(ListToolsRequestSchema, () => ({ tools }));
  server.server.setRequestHandler(CallToolRequestSchema, async ({ params }, extra) => {
    if (inFlight >= MAX_IN_FLIGHT_REQUESTS) return toolResult(new ToolError("QUEUE_SATURATED", true).toJSON(), true);
    inFlight++;
    try {
      const { signal } = extra;
      if (signal.aborted) throw new ToolError("CANCELLED");
      if (!Object.hasOwn(descriptions, params.name)) throw new ToolError("PARSE_FAILED");
      const service = await getService();
      if (signal.aborted) throw new ToolError("CANCELLED");
      const args = params.arguments ?? {};
      switch (params.name) {
        case "audit_resume": return toolResult(await service.auditResume(args as AuditInput, signal));
        case "batch_triage": {
          const progressToken = extra._meta?.progressToken;
          const progress = progressToken === undefined ? undefined : (completed: number, total: number) => {
            if (signal.aborted) return;
            void extra.sendNotification({
              method: "notifications/progress", params: { progressToken, progress: completed, total },
            }).catch(() => undefined);
          };
          return toolResult(await service.batchTriage(args as BatchTriageInput, signal, progress));
        }
        case "extract_document": return toolResult(await service.extractDocument(args as ExtractInput, signal));
        case "model_status":
          parseStatus(args);
          return toolResult(await service.modelStatus(signal));
        default: throw new ToolError("PARSE_FAILED");
      }
    } catch (error) {
      return toolResult(safeError(error, "PARSE_FAILED").toJSON(), true);
    } finally {
      inFlight--;
    }
  });
  return server;
}
