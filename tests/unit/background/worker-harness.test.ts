import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { releaseLock } from '@/background/single-flight-lock.js';
import type { RefreshJobSpec, WorkerCommand } from '@/background/types.js';
import { runRefreshJob, spawnDetachedWorker, triggerRefresh } from '@/background/worker-harness.js';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'paqad-bg-harness-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function makeSpec(overrides: Partial<RefreshJobSpec> = {}): RefreshJobSpec {
  return {
    jobId: 'test-job',
    lockDir: join(dir, 'locks', 'test-job.lock'),
    markerPath: join(dir, 'markers', 'test-job'),
    debounceMs: 0,
    staleLockMs: 60_000,
    worker: { modulePath: join(dir, 'worker.mjs') },
    ...overrides,
  };
}

describe('triggerRefresh', () => {
  it('spawns a detached worker and returns immediately', () => {
    const spec = makeSpec();
    const spawnWorker = vi.fn<(w: WorkerCommand) => void>();
    const result = triggerRefresh(spec, { spawnWorker });
    expect(result).toEqual({ spawned: true });
    expect(spawnWorker).toHaveBeenCalledTimes(1);
    expect(spawnWorker).toHaveBeenCalledWith(spec.worker);
    expect(existsSync(spec.lockDir)).toBe(true);
  });

  it('no-ops a second concurrent trigger while a worker is in-flight (single-flight)', () => {
    const spec = makeSpec();
    const spawnWorker = vi.fn<(w: WorkerCommand) => void>();
    const first = triggerRefresh(spec, { spawnWorker });
    const second = triggerRefresh(spec, { spawnWorker });
    expect(first).toEqual({ spawned: true });
    expect(second).toEqual({ spawned: false, reason: 'in-flight' });
    expect(spawnWorker).toHaveBeenCalledTimes(1);
  });

  it('coalesces a burst within the debounce window after a worker finishes', () => {
    const spec = makeSpec({ debounceMs: 1000 });
    const spawnWorker = vi.fn<(w: WorkerCommand) => void>();
    const stamp = 5_000_000_000;

    const first = triggerRefresh(spec, { spawnWorker, now: () => stamp });
    releaseLock(spec.lockDir);

    const second = triggerRefresh(spec, { spawnWorker, now: () => stamp + 500 });
    const third = triggerRefresh(spec, { spawnWorker, now: () => stamp + 1500 });

    expect(first).toEqual({ spawned: true });
    expect(second).toEqual({ spawned: false, reason: 'debounced' });
    expect(third).toEqual({ spawned: true });
    expect(spawnWorker).toHaveBeenCalledTimes(2);
  });

  it('reclaims a crashed worker’s stale lock and spawns again', () => {
    const spec = makeSpec();
    mkdirSync(spec.lockDir, { recursive: true });
    const old = Date.now() / 1000 - 3600;
    utimesSync(spec.lockDir, old, old);

    const spawnWorker = vi.fn<(w: WorkerCommand) => void>();
    const result = triggerRefresh(spec, { spawnWorker });
    expect(result).toEqual({ spawned: true });
    expect(spawnWorker).toHaveBeenCalledTimes(1);
  });

  it('releases the lock and rethrows when the spawn itself fails', () => {
    const spec = makeSpec();
    const spawnWorker = vi.fn(() => {
      throw new Error('spawn boom');
    });
    expect(() => triggerRefresh(spec, { spawnWorker })).toThrow('spawn boom');
    expect(existsSync(spec.lockDir)).toBe(false);
  });

  it('stays well under the hook→spawn time budget (~10ms)', () => {
    const spec = makeSpec();
    const spawnWorker = vi.fn<(w: WorkerCommand) => void>();
    const start = process.hrtime.bigint();
    triggerRefresh(spec, { spawnWorker });
    const elapsedMs = Number(process.hrtime.bigint() - start) / 1e6;
    expect(elapsedMs).toBeLessThan(10);
  });
});

describe('runRefreshJob', () => {
  it('runs the build then releases the lock', async () => {
    const spec = makeSpec();
    mkdirSync(spec.lockDir, { recursive: true });
    const build = vi.fn(async () => undefined);
    await runRefreshJob(spec, build);
    expect(build).toHaveBeenCalledTimes(1);
    expect(existsSync(spec.lockDir)).toBe(false);
  });

  it('releases the lock even when the build throws', async () => {
    const spec = makeSpec();
    mkdirSync(spec.lockDir, { recursive: true });
    await expect(
      runRefreshJob(spec, async () => {
        throw new Error('build failed');
      }),
    ).rejects.toThrow('build failed');
    expect(existsSync(spec.lockDir)).toBe(false);
  });
});

describe('spawnDetachedWorker', () => {
  async function cwdOf(worker: (script: string, out: string) => WorkerCommand): Promise<string> {
    const script = join(dir, 'print-cwd.mjs');
    const out = join(dir, 'cwd.txt');
    writeFileSync(
      script,
      "import { writeFileSync } from 'node:fs';\nwriteFileSync(process.argv[2] ?? process.env.PAQAD_TEST_OUT, process.cwd());\n",
    );
    spawnDetachedWorker(worker(script, out));
    await vi.waitFor(() => expect(existsSync(out)).toBe(true), { timeout: 10_000, interval: 50 });
    await vi.waitFor(() => expect(readFileSync(out, 'utf8')).not.toBe(''), { timeout: 5_000 });
    return realpathSync(readFileSync(out, 'utf8'));
  }

  it('AC-14: runs the worker in the working directory it names, so it holds no other folder', async () => {
    const elsewhere = mkdtempSync(join(tmpdir(), 'paqad-bg-cwd-'));
    try {
      const cwd = await cwdOf((script, out) => ({
        modulePath: script,
        args: [out],
        cwd: elsewhere,
      }));
      expect(cwd).toBe(realpathSync(elsewhere));
    } finally {
      rmSync(elsewhere, { recursive: true, force: true });
    }
  });

  it('runs the worker with no arguments in the current directory when it names none', async () => {
    const cwd = await cwdOf((script, out) => ({
      modulePath: script,
      env: { PAQAD_TEST_OUT: out },
    }));
    expect(cwd).toBe(realpathSync(process.cwd()));
  });
});
