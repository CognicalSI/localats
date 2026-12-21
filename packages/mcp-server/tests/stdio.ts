import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";
import type { PackCatalog } from "@cognical/localats/catalog";

type Frame = { jsonrpc: string; id?: number; method?: string; params?: Record<string, unknown>; result?: unknown; error?: unknown };

export const rssFor = (pid: number) => {
  const rows = execFileSync("ps", ["-axo", "pid=,ppid=,rss="], { encoding: "utf8" }).trim().split("\n")
    .map((line) => line.trim().split(/\s+/).map(Number));
  return { parentKiB: rows.find(([processId]) => processId === pid)?.[2] ?? 0,
    children: rows.filter(([, parentId]) => parentId === pid)
      .map(([processId, , rssKiB]) => ({ pid: processId, rssKiB })) };
};

export class Stdio {
  private readonly child;
  private readonly close;
  readonly frames: Frame[] = [];
  invalidLines = 0;
  stderr = "";
  private nextId = 1;

  constructor(args: string[] = [], { catalog, parserProbe = false, blockHeavyImports = true }:
    { catalog?: PackCatalog; parserProbe?: boolean; blockHeavyImports?: boolean } = {}) {
    this.child = spawn(process.execPath, [
      ...(blockHeavyImports ? ["--import", fileURLToPath(new URL("./fixtures/stdio-preload.mjs", import.meta.url))] : []),
      fileURLToPath(new URL("../dist/server-cli.js", import.meta.url)), ...args,
    ], {
      env: { ...process.env, NODE_OPTIONS: "", LOCALATS_TEST_CATALOG: catalog ? JSON.stringify(catalog) : "",
        LOCALATS_TEST_PARSER_PROBE: parserProbe ? "1" : "", LOCALATS_MODEL_DIR: undefined,
        LOCALATS_OFFLINE: "1" },
      stdio: ["pipe", "pipe", "pipe"],
    });
    const lines = createInterface({ input: this.child.stdout });
    lines.on("line", (line) => {
      try {
        const frame = JSON.parse(line);
        if (frame?.jsonrpc !== "2.0") this.invalidLines++;
        this.frames.push(frame);
      } catch { this.invalidLines++; }
    });
    this.child.stderr.setEncoding("utf8").on("data", (value: string) => { this.stderr += value; });
    this.close = once(this.child, "close");
  }

  get pid() { return this.child.pid!; }

  notify(method: string, params?: Record<string, unknown>) {
    this.child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");
  }

  request(method: string, params?: Record<string, unknown>) {
    const id = this.nextId++;
    this.child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    return id;
  }

  async waitFor(predicate: (frame: Frame) => boolean): Promise<Frame> {
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      const frame = this.frames.find(predicate);
      if (frame) return frame;
      if (this.child.exitCode !== null) throw new Error(`Stdio process exited: ${this.stderr}`);
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    throw new Error("Stdio response timed out.");
  }

  async response<T>(id: number): Promise<T> {
    const frame = await this.waitFor((entry) => entry.id === id);
    if (frame.error) throw new Error(JSON.stringify(frame.error));
    return frame.result as T;
  }

  async list() {
    await this.response(this.request("initialize", {
      protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "localats-test", version: "1" },
    }));
    this.notify("notifications/initialized");
    return (await this.response<{ tools: Tool[] }>(this.request("tools/list"))).tools;
  }

  call(name: string, args: Record<string, unknown> = {}, progressToken?: number) {
    return this.response<CallToolResult>(this.request("tools/call", {
      name, arguments: args, ...(progressToken !== undefined && { _meta: { progressToken } }),
    }));
  }

  async eof() {
    this.child.stdin.end();
    const timer = setTimeout(() => this.child.kill("SIGKILL"), 2000);
    try { return await this.close; }
    finally { clearTimeout(timer); }
  }
}
