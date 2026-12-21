import { availableParallelism, homedir } from "node:os";
import { isAbsolute, resolve } from "node:path";
import { parseArgs } from "node:util";
import { localPath, resolveDirectoryGrants } from "./local-path.js";
import type { DirectoryGrant } from "./local-path.js";
import { ToolError } from "./errors.js";

export interface PackStoreConfig {
  readonly modelDirectory: string;
  readonly cacheLocationKind: "default" | "custom";
  readonly offline: boolean;
  readonly modelBaseUrl: string;
}
export interface OperatorConfig extends PackStoreConfig {
  readonly cwd: string;
  readonly allowedRoots: readonly DirectoryGrant[];
  readonly allowDocumentText: boolean;
  readonly allowHardLinks: boolean;
  readonly ortThreads: number;
}

export function httpsBaseUrl(value: string): string {
  const url = URL.canParse(value) ? new URL(value) : undefined;
  if (!url || url.protocol !== "https:" || url.username || url.password
    || !/^https:\/\/[^/?#@\\\s]+(?:[/?#]|$)/i.test(value) || /[?#\\\s]/.test(value)) {
    throw new Error("The model base URL must be HTTPS with no credentials, query, or fragment.");
  }
  url.pathname = url.pathname.replace(/\/?$/, "/");
  return url.href;
}

function parseThreads(value: string | undefined): number {
  if (value === undefined) return Math.min(4, availableParallelism());
  const threads = Number(value);
  if (!/^[1-9][0-9]*$/.test(value) || !Number.isInteger(threads) || threads > 2_147_483_647) {
    throw new Error("ORT threads must be a positive 32-bit integer.");
  }
  return threads;
}

export async function parseConfig(args: readonly string[], env: NodeJS.ProcessEnv = process.env, cwd = process.cwd()): Promise<OperatorConfig> {
  let values;
  try {
    ({ values } = parseArgs({
      args: [...args],
      strict: true,
      allowPositionals: false,
      allowNegative: true,
      options: {
        "allow-dir": { type: "string", multiple: true },
        "allow-document-text": { type: "boolean" },
        "allow-hard-links": { type: "boolean" },
        "model-dir": { type: "string" },
        offline: { type: "boolean" },
        "ort-threads": { type: "string" },
        "model-base-url": { type: "string" },
      },
    }));
  } catch {
    throw new ToolError("ACCESS_DENIED");
  }

  const custom = values["model-dir"] ?? env.LOCALATS_MODEL_DIR;
  const envOffline = values.offline === undefined && env.LOCALATS_OFFLINE;
  if (custom === undefined && envOffline && envOffline !== "1" && envOffline !== "0") {
    throw new Error("LOCALATS_OFFLINE must be 0 or 1.");
  }
  const cacheHome = env.XDG_CACHE_HOME && isAbsolute(env.XDG_CACHE_HOME) ? env.XDG_CACHE_HOME : resolve(homedir(), ".cache");
  const modelDirectory = localPath(custom ?? resolve(cacheHome, "localats", "models"), cwd);
  const ortThreads = parseThreads(values["ort-threads"] ?? env.LOCALATS_ORT_THREADS);
  const modelBaseUrl = httpsBaseUrl(values["model-base-url"] ?? env.LOCALATS_MODEL_BASE_URL ?? "https://models.localats.com");
  const allowedRoots = await resolveDirectoryGrants(values["allow-dir"] ?? [], cwd);
  return Object.freeze({
    cwd, allowedRoots, modelDirectory, ortThreads, modelBaseUrl,
    cacheLocationKind: custom === undefined ? "default" : "custom",
    offline: custom !== undefined || (values.offline ?? envOffline === "1"),
    allowDocumentText: values["allow-document-text"] ?? false,
    allowHardLinks: values["allow-hard-links"] ?? false,
  });
}
