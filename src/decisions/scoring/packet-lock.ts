import { mkdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';

const LOCK_DIR = '.paqad/tmp/decision-locks';
const WAIT_STEP_MS = 20;
const STALE_MS = 30_000;

function pause(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

export function withPacketLock<T>(
  projectRoot: string,
  id: string,
  action: () => T,
  waitMs = 5000,
): T {
  const base = join(projectRoot, LOCK_DIR);
  mkdirSync(base, { recursive: true });
  const lock = join(base, `${id}.lock`);
  const deadline = Date.now() + waitMs;
  for (;;) {
    try {
      mkdirSync(lock);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      try {
        if (Date.now() - statSync(lock).mtimeMs > STALE_MS) rmSync(lock, { recursive: true });
      } catch {
        continue;
      }
      if (Date.now() > deadline) {
        throw new Error(`Another writer holds decision ${id}. Run the command again.`, {
          cause: error,
        });
      }
      pause(WAIT_STEP_MS);
    }
  }
  try {
    return action();
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}
