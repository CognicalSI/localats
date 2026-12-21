import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { ToolError } from "./errors.js";
import type { ToolErrorCode } from "./errors.js";

export function localPath(value: string, cwd: string): string {
  if (!value || value.includes("\0") || /^[\\/]{2}/.test(value)
    || process.platform !== "win32" && value.includes("\\")) throw new ToolError("ACCESS_DENIED");
  const windows = process.platform === "win32";
  const tail = windows ? value.replace(/^[a-zA-Z]:[\\/]/, "") : value;
  if (tail.includes(":") || tail.split(/[\\/]/).some((part) => part === ".."
    || windows && part !== "." && /[ .]$|^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i.test(part))) {
    throw new ToolError("ACCESS_DENIED");
  }
  return resolve(cwd, value);
}

export function contains(root: string, candidate: string): boolean {
  const difference = relative(root, candidate);
  return difference !== ".." && !difference.startsWith(".." + sep) && !isAbsolute(difference);
}

export interface DirectoryGrant {
  readonly requestedPath: string;
  readonly canonicalPath: string;
}

export async function canonicalDirectory(path: string): Promise<string> {
  const leaf = await lstat(path);
  if (!leaf.isDirectory()) throw new ToolError("ACCESS_DENIED");
  const canonical = await realpath(path);
  const stat = await lstat(canonical);
  if (!stat.isDirectory() || stat.dev !== leaf.dev || stat.ino !== leaf.ino) throw new ToolError("ACCESS_DENIED");
  return canonical;
}

export async function resolveDirectoryGrants(paths: readonly string[], cwd: string): Promise<readonly DirectoryGrant[]> {
  try {
    const requestedPaths = [...new Set(paths.map((path) => localPath(path, cwd)))];
    const grants = await Promise.all(requestedPaths.map(async (requestedPath) =>
      Object.freeze({ requestedPath, canonicalPath: await canonicalDirectory(requestedPath) })));
    return Object.freeze(grants);
  } catch {
    throw new ToolError("ACCESS_DENIED");
  }
}

const readFlags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

export async function openRegularFile(path: string, allowHardLinks = false) {
  const before = await lstat(path);
  if (!before.isFile() || !allowHardLinks && before.nlink !== 1) throw new ToolError("ACCESS_DENIED");
  const handle = await open(path, readFlags);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.dev !== before.dev || stat.ino !== before.ino
      || !allowHardLinks && stat.nlink !== 1) throw new ToolError("ACCESS_DENIED");
    return { handle, stat };
  } catch (error) {
    await handle.close();
    throw error;
  }
}

export async function readBounded(handle: FileHandle, limit: number, code: ToolErrorCode, signal?: AbortSignal) {
  const buffer = Buffer.allocUnsafe(Math.min(64 * 1024, limit + 1));
  const chunks: Buffer[] = [];
  let total = 0;
  for (;;) {
    if (signal?.aborted) throw new ToolError("CANCELLED");
    const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, limit + 1 - total), null);
    if (!bytesRead) return Buffer.concat(chunks, total);
    total += bytesRead;
    if (total > limit) throw new ToolError(code);
    chunks.push(Buffer.from(buffer.subarray(0, bytesRead)));
  }
}

export function hasFsCode(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}
