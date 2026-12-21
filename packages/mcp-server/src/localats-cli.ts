#!/usr/bin/env node
import { parseArgs } from "node:util";
import { parseConfig } from "./config.js";
import { safeError, ToolError } from "./errors.js";
import type { AuditInput } from "./tool-input.js";

const configOptions = {
  "allow-dir": { type: "string", multiple: true },
  "allow-document-text": { type: "boolean" },
  "model-dir": { type: "string" },
  offline: { type: "boolean" },
  "ort-threads": { type: "string" },
  "model-base-url": { type: "string" },
} as const;

const options = {
  ...configOptions,
  help: { type: "boolean", short: "h" },
  json: { type: "boolean" },
  "include-quotes": { type: "boolean" },
  language: { type: "string" },
  segment: { type: "string" },
  model: { type: "string" },
  "allow-fallback": { type: "boolean" },
  policy: { type: "string" },
  date: { type: "string" },
  "top-k": { type: "string" },
  "summary-only": { type: "boolean" },
  "redact-pii": { type: "boolean" },
  "diagnostics-only": { type: "boolean" },
} as const;

const location = ["model-dir", "offline"];
const document = ["allow-dir", "allow-document-text"];
const routing = ["language", "segment", "model", "allow-fallback", "policy", "date", "ort-threads"];
const commands = {
  "model install": { min: 0, max: 1, flags: [...location, "model-base-url"] },
  "model-status": { min: 0, max: 0, flags: location },
  audit: { min: 2, max: 2, flags: [...document, ...location, ...routing, "include-quotes"] },
  triage: { min: 2, max: 2, flags: [...document, ...location, ...routing, "top-k", "summary-only", "redact-pii"] },
  extract: { min: 1, max: 1, flags: [...document, "diagnostics-only"] },
} as const;

type Command = keyof typeof commands;
const DEFAULT_PACK = "localats-v1-32m-tech-en";
const help = `Usage: localats <command> [options]

  model install [pack-id]  Verify and install a pack in the managed cache.
  model-status             Check the installed model pack.
  audit <resume> <job>      Audit a resume against a job description.
  triage <dir> <job>        Compare authorized resumes against one job.
  extract <file>            Extract document text or diagnostics.

Model commands:
  --model-dir <dir>         Use a verified read-only pack (implies --offline).
  --offline                 Prohibit online provisioning.
  --model-base-url <url>    HTTPS base URL for model install.
Document commands:
  --allow-dir <dir>         Required directory grant. May be repeated.
  --allow-document-text     Authorize document text disclosure.
Audit and triage:
  --language <code> --segment <name> --model <id> --allow-fallback
  --policy <strict|balanced> --date <YYYY-MM-DD> --ort-threads <n>
Audit:   --include-quotes
Triage:  --top-k <n> --[no-]summary-only --[no-]redact-pii
Extract: --diagnostics-only

  --json                    Print the structured result or error.
  --help, -h                Show this help.
`;

function readArgs(args: string[]) {
  try {
    const { values, positionals, tokens } = parseArgs({
      args, options, allowPositionals: true, allowNegative: true, tokens: true,
    });
    if (values.help || args.length === 0) return { values };
    const [verb, subcommand] = positionals;
    if (verb === "model install") throw new ToolError("PARSE_FAILED");
    const command = verb === "model" ? `model ${subcommand}` : verb;
    if (!command || !Object.hasOwn(commands, command)) throw new ToolError("PARSE_FAILED");
    const selected = command as Command;
    const operands = positionals.slice(selected === "model install" ? 2 : 1);
    const { min, max, flags } = commands[selected];
    if (operands.length < min || operands.length > max) throw new ToolError("PARSE_FAILED");

    const operatorFlags: string[] = [];
    for (const token of tokens) {
      if (token.kind !== "option") continue;
      const { name, rawName, value } = token;
      const negated = rawName.startsWith("--no-");
      if ((negated && name !== "summary-only" && name !== "redact-pii")
        || (!flags.includes(name) && name !== "json" && name !== "help")) throw new ToolError("PARSE_FAILED");
      if (Object.hasOwn(configOptions, name)) {
        operatorFlags.push(value === undefined ? rawName : `${rawName}=${value}`);
      }
    }
    return { command: selected, operands, values, operatorFlags };
  } catch (error) {
    throw safeError(error, "PARSE_FAILED");
  }
}

function statusCode(status: { installedModels: { integrity: string }[]; offlineReady: boolean }) {
  if (status.installedModels.some(({ integrity }) => integrity === "failed")) return 1;
  return status.offlineReady ? 0 : 2;
}

function describeStatus(code: number): string {
  if (code === 0) return "The model pack is verified and ready offline.";
  if (code === 2) return "No model pack is installed.";
  return "A model pack could not be verified.";
}

async function execute(args: Required<ReturnType<typeof readArgs>>, signal: AbortSignal) {
  const { command, operands: [first, second], values, operatorFlags } = args;
  const operator = await parseConfig(operatorFlags);
  if (command === "model install") {
    const { ModelPackStore } = await import("./pack-store.js");
    const store = new ModelPackStore(operator);
    const identity = await store.installPack(first ?? DEFAULT_PACK, signal);
    const result = await store.inspect(signal);
    if (!result.installedModels.some(({ modelId, integrity }) => modelId === identity.modelId && integrity === "verified")) {
      throw new ToolError("MODEL_INTEGRITY_FAILED");
    }
    return { result, code: 0, message: "The model pack is installed and verified." };
  }

  if (command !== "model-status" && operator.allowedRoots.length === 0) throw new ToolError("ACCESS_DENIED");
  const { LocalAtsService } = await import("./service.js");
  const service = new LocalAtsService(operator);
  const selectors = {
    language: values.language,
    segment: values.segment,
    model: values.model,
    allow_fallback: values["allow-fallback"],
    policy: values.policy as AuditInput["policy"],
    evaluation_date: values.date,
  };
  try {
    switch (command) {
      case "audit": {
        const result = await service.auditResume({
          ...selectors, resume_path: first, job_path: second, include_quotes: values["include-quotes"],
        }, signal);
        const score = result.kind === "full" ? result.report.score : result.score;
        const warning = result.routing.warning;
        return { result, code: score.verdict === "Strong Match" ? 0 : 2,
          message: `${score.verdict} (${score.matchScore}%).${warning ? ` ${warning}` : ""}` };
      }
      case "triage": {
        const result = await service.batchTriage({
          ...selectors, resume_dir: first, job_path: second,
          top_k: values["top-k"] === undefined ? undefined : Number(values["top-k"]),
          summary_only: values["summary-only"], redact_pii: values["redact-pii"],
        }, signal);
        const code = result.errors.length === 0 ? 0 : result.candidates.length > 0 ? 2 : 1;
        const ranking = result.rankingSuppressed ? " Ranking withheld." : "";
        const warning = result.routing.warning ? ` ${result.routing.warning}` : "";
        return { result, code,
          message: `Returned ${result.candidates.length} scored candidates and ${result.errors.length} candidate errors.${ranking}${warning}` };
      }
      case "extract": {
        const result = await service.extractDocument({ file_path: first, diagnostics_only: values["diagnostics-only"] }, signal);
        return { result, code: 0, message: `${result.format.toUpperCase()} document with ${result.wordCount} words.` };
      }
      case "model-status": {
        const result = await service.modelStatus(signal);
        const code = statusCode(result);
        return { result, code, message: describeStatus(code) };
      }
    }
  } finally {
    await service.dispose();
  }
}

async function main(args: string[]): Promise<number> {
  // Preserve machine-readable errors even when command parsing fails.
  const modeArgs = args.includes("--") ? args.slice(0, args.indexOf("--")) : args;
  let asJson = modeArgs.includes("--json");
  const controller = new AbortController();
  const cancel = () => controller.abort();
  process.on("SIGINT", cancel);
  process.on("SIGTERM", cancel);
  try {
    const parsed = readArgs(args);
    asJson = parsed.values.json === true;
    if (!parsed.command) {
      process.stdout.write(help);
      return 0;
    }
    const { result, code, message } = await execute(parsed, controller.signal);
    if (controller.signal.aborted) throw new ToolError("CANCELLED");
    process.stdout.write((asJson ? JSON.stringify(result) : message) + "\n");
    return code;
  } catch (error) {
    const result = controller.signal.aborted ? new ToolError("CANCELLED") : safeError(error, "PARSE_FAILED");
    const receipt = result.toJSON();
    if (asJson) process.stdout.write(JSON.stringify(receipt) + "\n");
    else process.stderr.write([receipt.message, receipt.action].filter(Boolean).join("\n") + "\n");
    return 1;
  } finally {
    process.off("SIGINT", cancel);
    process.off("SIGTERM", cancel);
  }
}

process.exitCode = await main(process.argv.slice(2));
