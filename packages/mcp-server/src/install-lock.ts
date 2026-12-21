import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { link, open, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { ToolError } from "./errors.js";
import { hasFsCode, openRegularFile, readBounded } from "./local-path.js";

const busy = () => new ToolError("QUEUE_SATURATED", true);

async function snapshot(path: string) {
  try {
    const { handle, stat } = await openRegularFile(path, true);
    try {
      const text = (await readBounded(handle, 512, "MODEL_INTEGRITY_FAILED")).toString("utf8");
      const { pid } = JSON.parse(text);
      if (!Number.isInteger(pid) || pid < 1 || pid > 2_147_483_647) throw new ToolError("MODEL_INTEGRITY_FAILED");
      return { pid, key: `${stat.dev}:${stat.ino}:${text}` };
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (hasFsCode(error, "ENOENT")) return undefined;
    throw new ToolError("MODEL_INTEGRITY_FAILED");
  }
}

function exited(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return hasFsCode(error, "ESRCH");
  }
}

export async function acquireInstallLock(path: string): Promise<() => Promise<void>> {
  // The claim is populated before publishing it. An installer killed midway
  // through the write cannot leave a shared lock with an unreadable PID.
  const directory = dirname(path);
  const token = randomUUID();
  const claim = join(directory, `.claim-${token}`);
  const entry = JSON.stringify({ pid: process.pid, token });
  const handle = await open(claim, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
  try {
    try {
      await handle.writeFile(entry);
      await handle.sync();
    } finally {
      await handle.close();
    }
    try {
      await link(claim, path);
    } catch (error) {
      if (!hasFsCode(error, "EEXIST")) throw error;
      const observed = await snapshot(path);
      if (observed) {
        if (!exited(observed.pid)) throw busy();
        // Only one process may remove this particular stale record. The
        // recovery guard itself uses the same recoverable lock protocol.
        const key = createHash("sha256").update(path + "\0" + observed.key).digest("hex");
        const releaseRecovery = await acquireInstallLock(join(directory, `.reap-${key}`));
        try {
          const current = await snapshot(path);
          if (current?.key === observed.key && exited(current.pid)) await unlink(path);
          await link(claim, path);
        } finally {
          await releaseRecovery();
        }
      } else {
        await link(claim, path);
      }
    }
  } catch (error) {
    if (hasFsCode(error, "EEXIST")) throw busy();
    throw error;
  } finally {
    await unlink(claim).catch(() => undefined);
  }
  const owned = await snapshot(path);
  return async () => {
    if (owned && (await snapshot(path))?.key === owned.key) await unlink(path);
  };
}
