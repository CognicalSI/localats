import { lstat, opendir, realpath } from "node:fs/promises";
import { basename, extname, join, relative, sep } from "node:path";
import type { OperatorConfig } from "./config.js";
import { ToolError, safeError } from "./errors.js";
import { canonicalDirectory, contains, localPath, openRegularFile, readBounded } from "./local-path.js";

export const MAX_FILE_BYTES = 25 * 1024 * 1024;
export const MAX_BATCH_FILES = 100;
export const MAX_DIRECTORY_ENTRIES = 500;
export const MAX_RESUME_CHARS = 200_000;
export const MAX_JD_CHARS = 20_000;
const DOCUMENT_EXTENSIONS = new Set([".txt", ".md", ".docx", ".pdf"]);

export class SafeFileReader {
  private readonly roots: ReadonlyArray<{ prefix: string; root: string }>;
  private readonly cwd: string;
  private readonly allowHardLinks: boolean;

  constructor({ allowedRoots, cwd, allowHardLinks }: Pick<OperatorConfig, "allowedRoots" | "cwd" | "allowHardLinks">) {
    this.roots = allowedRoots.flatMap(({ requestedPath, canonicalPath }) => {
      const paths = [{ prefix: canonicalPath, root: canonicalPath }];
      if (requestedPath !== canonicalPath) paths.push({ prefix: requestedPath, root: canonicalPath });
      return paths;
    }).sort((a, b) => b.prefix.length - a.prefix.length);
    this.cwd = cwd;
    this.allowHardLinks = allowHardLinks;
  }

  // Walk from the operator's canonical grant to reject symlinks even when
  // they point to another location within the grant.
  private async authorize(path: string, directory: boolean): Promise<string> {
    const requested = localPath(path, this.cwd);
    const grant = this.roots.find(({ prefix }) => contains(prefix, requested));
    if (!grant) throw new ToolError("ACCESS_DENIED");
    const { prefix, root } = grant;
    if (await canonicalDirectory(root) !== root || prefix !== root && await canonicalDirectory(prefix) !== root) {
      throw new ToolError("ACCESS_DENIED");
    }
    let walked = root;
    const parts = relative(prefix, requested).split(sep).filter(Boolean);
    for (const [index, part] of parts.entries()) {
      walked = join(walked, part);
      const stat = await lstat(walked);
      if (stat.isSymbolicLink() || (index < parts.length - 1 && !stat.isDirectory())) {
        throw new ToolError("ACCESS_DENIED");
      }
    }
    const stat = await lstat(walked);
    if (directory ? !stat.isDirectory() : !stat.isFile() || !this.allowHardLinks && stat.nlink !== 1) {
      throw new ToolError("ACCESS_DENIED");
    }
    if (await realpath(walked) !== walked) throw new ToolError("ACCESS_DENIED");
    return walked;
  }

  async readFile(path: string, signal?: AbortSignal): Promise<{ bytes: Buffer; filename: string }> {
    try {
      if (signal?.aborted) throw new ToolError("CANCELLED");
      const candidate = await this.authorize(path, false);
      const { handle, stat } = await openRegularFile(candidate, this.allowHardLinks);
      try {
        await this.authorize(candidate, false);
        const after = await lstat(candidate);
        if (after.ino !== stat.ino || after.dev !== stat.dev) throw new ToolError("ACCESS_DENIED");
        if (stat.size > MAX_FILE_BYTES) throw new ToolError("FILE_LIMIT_EXCEEDED");
        const bytes = await readBounded(handle, MAX_FILE_BYTES, "FILE_LIMIT_EXCEEDED", signal);
        return { bytes, filename: basename(candidate) };
      } finally {
        await handle.close();
      }
    } catch (error) {
      throw safeError(error, "ACCESS_DENIED");
    }
  }

  async scanDirectory(path: string, signal?: AbortSignal): Promise<string[]> {
    try {
      if (signal?.aborted) throw new ToolError("CANCELLED");
      const directory = await this.authorize(path, true);
      const handle = await opendir(directory, { bufferSize: 1 });
      try {
        await this.authorize(directory, true);
        let examined = 0;
        const files: string[] = [];
        for (;;) {
          if (signal?.aborted) throw new ToolError("CANCELLED");
          const entry = await handle.read();
          if (!entry) return files.sort();
          if (examined === MAX_DIRECTORY_ENTRIES) throw new ToolError("BATCH_LIMIT_EXCEEDED");
          examined++;
          if (!DOCUMENT_EXTENSIONS.has(extname(entry.name).toLowerCase()) || entry.isDirectory()) continue;
          files.push(await this.authorize(join(directory, entry.name), false));
          if (files.length > MAX_BATCH_FILES) throw new ToolError("BATCH_LIMIT_EXCEEDED");
        }
      } finally {
        await handle.close();
      }
    } catch (error) {
      throw safeError(error, "ACCESS_DENIED");
    }
  }
}
