import { fork } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";
import { serialize } from "node:v8";
import { isToolErrorCode, safeError, ToolError } from "./errors.js";
import type { ToolErrorCode } from "./errors.js";

export interface ChildLimits {
  requestBytes: number;
  responseBytes: number;
  timeoutMs: number;
  failureCode: ToolErrorCode;
}

interface Request { id: number; input: unknown }
interface Reply { id: number; result?: unknown; code?: ToolErrorCode; retryable?: boolean }
interface Connection { process: ChildProcess; closed: Promise<void> }

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function fits(value: unknown, limit: number): boolean {
  try { return serialize(value).byteLength <= limit; }
  catch { return false; }
}

function workerEnvironment(): NodeJS.ProcessEnv {
  // Windows resolves system DLLs through these variables. Launch through
  // Node's absolute executable path and keep the rest of the environment out.
  return process.platform === "win32"
    ? { SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR }
    : {};
}

/** One bounded, serial IPC channel. Raw child output is drained and discarded. */
export class IsolatedChild {
  private connection?: Connection;
  private closing?: Promise<void>;
  private queue = Promise.resolve();
  private outstanding = 0;
  private nextId = 0;
  private stdoutBytes = 0;
  private stderrBytes = 0;

  constructor(private readonly module: URL, private readonly limits: Readonly<ChildLimits>,
    private readonly onExit?: () => void) {
    if (!Number.isSafeInteger(limits.timeoutMs) || limits.timeoutMs < 1 || limits.timeoutMs > 2_147_483_647) {
      throw new RangeError("Invalid child timeout.");
    }
  }

  get streamCounts() { return { stdoutBytes: this.stdoutBytes, stderrBytes: this.stderrBytes }; }

  private open(): Connection {
    const child = fork(fileURLToPath(this.module), [], {
      stdio: ["ignore", "pipe", "pipe", "ipc"], env: workerEnvironment(),
      execArgv: [], serialization: "advanced", windowsHide: true,
    });
    child.stdout?.on("data", (chunk: Buffer) => { this.stdoutBytes += chunk.length; });
    child.stderr?.on("data", (chunk: Buffer) => { this.stderrBytes += chunk.length; });
    // A per-call listener handles errors; this also covers the idle process.
    child.on("error", () => undefined);
    const closed = new Promise<void>((resolve) => {
      child.once("close", () => {
        if (this.connection?.process === child) {
          this.connection = undefined;
          this.onExit?.();
        }
        resolve();
      });
    });
    return this.connection = { process: child, closed };
  }

  run<Result>(input: unknown, signal?: AbortSignal): Promise<Result> {
    if (this.closing || signal?.aborted) return Promise.reject(new ToolError("CANCELLED"));
    if (this.outstanding >= 3) return Promise.reject(new ToolError("QUEUE_SATURATED", true));
    const request = { id: this.nextId++, input };
    if (!fits(request, this.limits.requestBytes)) return Promise.reject(new ToolError("FILE_LIMIT_EXCEEDED"));
    this.outstanding++;
    const task = this.queue.then(() => this.exchange<Result>(request, signal));
    this.queue = task.then(() => undefined, () => undefined);
    return task.finally(() => { this.outstanding--; });
  }

  private async exchange<Result>(request: Request, signal?: AbortSignal): Promise<Result> {
    if (this.closing || signal?.aborted) throw new ToolError("CANCELLED");
    let connection: Connection | undefined;
    let reply: Reply;
    try {
      if (this.connection && !this.connection.process.connected) {
        this.connection.process.kill("SIGKILL");
        await this.connection.closed;
      }
      if (this.closing || signal?.aborted) throw new ToolError("CANCELLED");
      connection = this.connection ?? this.open();
      const child = connection.process;
      reply = await new Promise<Reply>((resolve, reject) => {
        const cleanup = () => {
          clearTimeout(timer);
          child.removeListener("message", receive);
          child.removeListener("close", disconnected);
          child.removeListener("error", disconnected);
          child.removeListener("disconnect", disconnected);
          signal?.removeEventListener("abort", cancelled);
        };
        const fail = (error: ToolError) => { cleanup(); reject(error); };
        const disconnected = () => fail(new ToolError(this.closing ? "CANCELLED" : this.limits.failureCode, true));
        const cancelled = () => fail(new ToolError("CANCELLED"));
        const receive = (data: unknown) => {
          if (!record(data) || data.id !== request.id || !fits(data, this.limits.responseBytes)) {
            fail(new ToolError(this.limits.failureCode));
            return;
          }
          const success = Object.hasOwn(data, "result");
          if (success ? Object.hasOwn(data, "code") : !isToolErrorCode(data.code)) {
            fail(new ToolError(this.limits.failureCode));
            return;
          }
          cleanup();
          resolve(data as unknown as Reply);
        };
        const timer = setTimeout(() => fail(new ToolError("TIMEOUT", true)), this.limits.timeoutMs);
        child.on("message", receive);
        child.once("close", disconnected);
        child.once("error", disconnected);
        child.once("disconnect", disconnected);
        signal?.addEventListener("abort", cancelled, { once: true });
        try { child.send(request, (error) => { if (error) disconnected(); }); }
        catch { disconnected(); }
      });
    } catch (error) {
      if (connection) {
        connection.process.kill("SIGKILL");
        await connection.closed;
      }
      throw safeError(error, this.limits.failureCode);
    }
    if (reply.code) throw new ToolError(reply.code, reply.retryable === true);
    return reply.result as Result;
  }

  dispose(): Promise<void> {
    return this.closing ??= this.close();
  }

  private async close() {
    const connection = this.connection;
    if (!connection) return;
    if (this.outstanding || !connection.process.connected) {
      connection.process.kill("SIGKILL");
      await connection.closed;
      return;
    }
    const timeout = setTimeout(() => connection.process.kill("SIGKILL"), 1000);
    try {
      connection.process.send({ shutdown: true }, (error) => {
        if (error) connection.process.kill("SIGKILL");
      });
      await connection.closed;
    } finally {
      clearTimeout(timeout);
    }
  }
}

export function serveChild(limits: Readonly<ChildLimits>, run: (request: unknown) => Promise<unknown>,
  dispose?: () => Promise<void>) {
  if (!process.send) return;
  let busy = false;
  process.once("disconnect", () => process.exit(0));
  process.on("message", async (request: unknown) => {
    if (busy || !record(request)) { process.exitCode = 1; process.disconnect(); return; }
    busy = true;
    if (request.shutdown === true) {
      try { await dispose?.(); }
      finally { process.disconnect(); }
      return;
    }
    if (typeof request.id !== "number" || !Number.isSafeInteger(request.id)) {
      process.exitCode = 1;
      process.disconnect();
      return;
    }
    let reply: Reply;
    try {
      if (!fits(request, limits.requestBytes)) throw new ToolError("FILE_LIMIT_EXCEEDED");
      reply = { id: request.id, result: await run(request.input) };
      if (!fits(reply, limits.responseBytes)) throw new ToolError("FILE_LIMIT_EXCEEDED");
    } catch (error) {
      const safe = safeError(error, limits.failureCode);
      reply = { id: request.id, code: safe.code, retryable: safe.retryable };
    }
    busy = false;
    if (process.connected) process.send!(reply, (error) => { if (error && process.connected) process.disconnect(); });
  });
}
