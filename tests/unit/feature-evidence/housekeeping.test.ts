import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import type { WorkerCommand } from '@/background/types.js';
import { resolveHousekeepingSettings, type HousekeepingSettings } from '@/core/framework-config.js';
import { takeHousekeepingLock } from '@/core/fs/paqad-remove.js';
import { seedFeatureRecord } from '@/feature-evidence/feature-record.js';
import {
  HOUSEKEEPING_INTERVAL_MS,
  planPrune,
  runPrune,
  scheduleHousekeeping,
  type CheckpointRefStore,
  type PruneRunOptions,
} from '@/feature-evidence/housekeeping.js';
import type { FeatureLane, FeatureStatus } from '@/feature-evidence/types.js';
import { sweepGoneHeartbeats } from '@/health/heartbeat-files.js';

const NOW = Date.parse('2026-06-01T00:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const OLD_CHANGE = '01H0000000000000000000000A';
const OLD_RECENT = '01H0000000000000000000000B';
const LIVENESS = { bootId: 'boot-a', hostId: 'host-a', pidAlive: () => false };
const DEFAULTS: HousekeepingSettings = {
  enabled: true,
  sessionKeepDays: 14,
  ledgerKeepDays: 90,
  ledgerKeepChanges: 50,
  prunesBundles: true,
};

const roots: string[] = [];
afterEach(() => {
  while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true });
});

function project(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'paqad-housekeeping-')));
  roots.push(root);
  mkdirSync(join(root, '.paqad'), { recursive: true });
  return root;
}

function ulid(index: number): string {
  let tail = '';
  let rest = index;
  for (let digit = 0; digit < 5; digit += 1) {
    tail = CROCKFORD[rest % 32] + tail;
    rest = Math.floor(rest / 32);
  }
  return `01M8NKSK000000000000${'0'}${tail}`;
}

function setAge(path: string, ageMs: number): void {
  const seconds = (NOW - ageMs) / 1000;
  utimesSync(path, seconds, seconds);
}

function write(root: string, rel: string, body: string, ageMs = 0): string {
  const path = join(root, rel);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, body);
  setAge(path, ageMs);
  return path;
}

interface BundleSpec {
  status?: FeatureStatus;
  lane?: FeatureLane;
  closedAgo?: number;
  name?: string;
}

function bundle(root: string, index: number, spec: BundleSpec = {}): string {
  const dir = spec.name ?? `change-${index}-${ulid(index)}`;
  seedFeatureRecord(root, dir, {
    adapter: 'claude-code',
    sessionId: 'ses-author',
    lane: spec.lane ?? 'fast',
    status: spec.status ?? 'done',
    now: () => new Date(NOW - (spec.closedAgo ?? 100 * DAY)),
  });
  write(root, `.paqad/ledger/feature-evidence/${dir}/report.html`, 'x'.repeat(100));
  return dir;
}

function bundlePath(dir: string): string {
  return `.paqad/ledger/feature-evidence/${dir}`;
}

interface SessionSpec {
  ageMs: number;
  beating?: boolean;
  active?: string | null;
  paused?: string[];
}

function session(root: string, id: string, spec: SessionSpec): string[] {
  const files = [
    write(root, `.paqad/session/hud/${id}.json`, '{}', spec.ageMs),
    write(root, `.paqad/session/stage-settings.d/${id}.json`, '{}', spec.ageMs),
    write(root, `.paqad/session/plugin-active.d/${id}`, '{}', spec.ageMs),
  ];
  if (spec.beating === true) {
    files.push(
      write(
        root,
        `.paqad/session/hud/${id}.live`,
        JSON.stringify({ session_id: id, written_at: new Date(NOW - 1_000).toISOString() }),
        spec.ageMs,
      ),
    );
  }
  if (spec.active !== undefined || spec.paused !== undefined) {
    files.push(
      write(
        root,
        `.paqad/ledger/feature-evidence/_session/${id}.json`,
        JSON.stringify({
          schema_version: 1,
          doc_type: 'paqad.feature-session',
          session_id: id,
          active: spec.active ?? null,
          paused: spec.paused ?? [],
          lane: null,
          updated_at: new Date(NOW - spec.ageMs).toISOString(),
        }),
        spec.ageMs,
      ),
    );
  }
  return files;
}

function opts(extra: Partial<PruneRunOptions> = {}): PruneRunOptions {
  return {
    origin: 'prune',
    now: () => NOW,
    env: {},
    settings: DEFAULTS,
    liveness: LIVENESS,
    ...extra,
  };
}

function git(root: string, ...args: string[]): void {
  execFileSync('git', args, { cwd: root, stdio: 'ignore' });
}

function paths(result: { items: Array<{ path: string }> }): string[] {
  return result.items.map((item) => item.path);
}

describe('housekeeping plan and prune run (HK-2, HK-3, HK-5)', () => {
  it('AC-13: dry run lists exactly what the real run removes, at the 14-day, 90-day and 50-change boundaries', () => {
    const root = project();
    for (let index = 0; index < 50; index += 1) {
      bundle(root, index, { closedAgo: 100 * DAY + index * 1_000 });
    }
    const oldest = bundle(root, 50, { closedAgo: 200 * DAY });
    session(root, 'ses-exact', { ageMs: 14 * DAY });
    const over = session(root, 'ses-over', { ageMs: 14 * DAY + 1_000 });

    const dry = runPrune(root, opts({ dryRun: true }));
    expect(dry.status).toBe('done');
    expect(paths(dry)).toEqual([
      '.paqad/session/hud/ses-over.json',
      '.paqad/session/plugin-active.d/ses-over',
      '.paqad/session/stage-settings.d/ses-over.json',
      bundlePath(oldest),
    ]);
    for (const file of over) expect(existsSync(file)).toBe(true);

    const real = runPrune(root, opts());
    expect(real.status).toBe('done');
    expect(paths(real)).toEqual(paths(dry));
    expect(real.bytes).toBe(dry.bytes);
    expect(real.bytes).toBeGreaterThan(0);
    for (const file of over) expect(existsSync(file)).toBe(false);
    expect(existsSync(join(root, bundlePath(oldest)))).toBe(false);
    expect(existsSync(join(root, '.paqad/session/hud/ses-exact.json'))).toBe(true);
    expect(planPrune(root, opts()).items).toEqual([]);
  });

  it('AC-13: keeps a bundle closed exactly 90 days ago and removes one a second older', () => {
    const root = project();
    const exact = bundle(root, 1, { closedAgo: 90 * DAY });
    const older = bundle(root, 2, { closedAgo: 90 * DAY + 1_000 });
    const plan = planPrune(root, opts({ settings: { ...DEFAULTS, ledgerKeepChanges: 0 } }));
    expect(paths(plan)).toEqual([bundlePath(older)]);
    expect(paths(plan)).not.toContain(bundlePath(exact));
  });

  it('AC-13: never removes an open or paused change, nor the files of a session that holds one', () => {
    const root = project();
    const open = bundle(root, 1, { status: 'active', closedAgo: 400 * DAY });
    const paused = bundle(root, 2, { status: 'paused', closedAgo: 400 * DAY });
    const closed = bundle(root, 3, { closedAgo: 400 * DAY });
    session(root, 'ses-pauser', { ageMs: 60 * DAY, paused: [paused] });
    session(root, 'ses-ended', { ageMs: 60 * DAY, active: closed });
    const result = runPrune(root, opts({ settings: { ...DEFAULTS, ledgerKeepChanges: 0 } }));
    expect(paths(result)).toContain(bundlePath(closed));
    expect(paths(result)).toContain('.paqad/ledger/feature-evidence/_session/ses-ended.json');
    expect(paths(result).some((path) => path.includes('ses-pauser'))).toBe(false);
    expect(existsSync(join(root, bundlePath(open)))).toBe(true);
    expect(existsSync(join(root, bundlePath(paused)))).toBe(true);
    expect(existsSync(join(root, '.paqad/session/hud/ses-pauser.json'))).toBe(true);
  });

  it('AC-13: removes nothing while a lane runs, in the dry run and the real run alike', () => {
    const root = project();
    const running = bundle(root, 1, { status: 'active', closedAgo: 1_000 });
    const closed = bundle(root, 2, { closedAgo: 400 * DAY });
    session(root, 'ses-lane', { ageMs: 0, beating: true, active: running });
    const old = session(root, 'ses-old', { ageMs: 60 * DAY });
    const dry = runPrune(root, opts({ dryRun: true }));
    const real = runPrune(root, opts({ settings: { ...DEFAULTS, ledgerKeepChanges: 0 } }));
    for (const result of [dry, real]) {
      expect(result.status).toBe('blocked');
      expect(result.reason).toContain(`change ${running} is running in session ses-lane`);
      expect(result.items).toEqual([]);
    }
    for (const file of old) expect(existsSync(file)).toBe(true);
    expect(existsSync(join(root, bundlePath(closed)))).toBe(true);
  });

  it('AC-13: never touches a committed file or a file git does not ignore', () => {
    const root = project();
    git(root, 'init', '-q');
    write(root, '.paqad/.gitignore', 'session/hud/\nsession/plugin-active.d/\nledger/\n');
    const committed = session(root, 'ses-committed', { ageMs: 60 * DAY });
    git(root, 'add', '-f', '.paqad/session/hud/ses-committed.json');
    git(root, '-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-qm', 'fixture');
    const old = session(root, 'ses-old', { ageMs: 60 * DAY });

    const dry = runPrune(root, opts({ dryRun: true }));
    const result = runPrune(root, opts());
    expect(paths(result)).toEqual(paths(dry));
    expect(paths(result)).toEqual([
      '.paqad/session/plugin-active.d/ses-committed',
      '.paqad/session/hud/ses-old.json',
      '.paqad/session/plugin-active.d/ses-old',
    ]);
    expect(result.refused).toEqual(
      expect.arrayContaining([
        { path: '.paqad/session/hud/ses-committed.json', reason: 'tracked' },
        { path: '.paqad/session/stage-settings.d/ses-old.json', reason: 'not-ignored' },
      ]),
    );
    expect(existsSync(committed[0]!)).toBe(true);
    expect(existsSync(old[1]!)).toBe(true);
    expect(existsSync(old[0]!)).toBe(false);
  });

  it('AC-16: leaves a symlink and its target outside .paqad/ alone and counts it as refused in the log line', () => {
    const root = project();
    const outside = write(root, 'outside.txt', 'precious', 60 * DAY);
    mkdirSync(join(root, '.paqad/session/hud'), { recursive: true });
    symlinkSync(outside, join(root, '.paqad/session/hud/ses-link.json'));
    const outsideDir = join(root, 'elsewhere');
    mkdirSync(outsideDir);
    writeFileSync(join(outsideDir, 'feature.json'), '{}');
    mkdirSync(join(root, '.paqad/ledger/feature-evidence'), { recursive: true });
    symlinkSync(outsideDir, join(root, `.paqad/ledger/feature-evidence/linked-${ulid(9)}`));

    const result = runPrune(root, opts());
    expect(result.refused).toEqual(
      expect.arrayContaining([
        { path: '.paqad/session/hud/ses-link.json', reason: 'symlink' },
        { path: `.paqad/ledger/feature-evidence/linked-${ulid(9)}`, reason: 'symlink' },
      ]),
    );
    expect(readFileSync(outside, 'utf8')).toBe('precious');
    expect(existsSync(join(outsideDir, 'feature.json'))).toBe(true);
    const log = readFileSync(join(root, '.paqad/logs/housekeeping.log'), 'utf8').trim();
    expect(log.split('\n')).toHaveLength(1);
    expect(log).toMatch(
      / prune: done session_files=0 bundles=0 checkpoint_refs=0 bytes=0 refused=2 /u,
    );
  });

  it('AC-17: keeps exactly 5 closed full-lane bundles even when all are past both limits', () => {
    const root = project();
    const full = [1, 2, 3, 4, 5].map((index) =>
      bundle(root, index, { lane: 'full', closedAgo: (300 + index) * DAY }),
    );
    const fast = bundle(root, 6, { lane: 'fast', closedAgo: 300 * DAY });
    const result = runPrune(root, opts({ settings: { ...DEFAULTS, ledgerKeepChanges: 0 } }));
    expect(paths(result)).toEqual([bundlePath(fast)]);
    for (const dir of full) expect(existsSync(join(root, bundlePath(dir)))).toBe(true);

    const sixth = bundle(root, 7, { lane: 'full', closedAgo: 500 * DAY });
    const again = runPrune(root, opts({ settings: { ...DEFAULTS, ledgerKeepChanges: 0 } }));
    expect(paths(again)).toEqual([bundlePath(sixth)]);
  });

  it('AC-18: prunes a change-<ULID> folder like an <issue>-<slug>-<ULID> folder', () => {
    const root = project();
    const bare = bundle(root, 1, { name: `change-${ulid(1)}`, closedAgo: 300 * DAY });
    const named = bundle(root, 2, { name: `ORD-7-tidy-up-${ulid(2)}`, closedAgo: 300 * DAY });
    const result = runPrune(root, opts({ settings: { ...DEFAULTS, ledgerKeepChanges: 0 } }));
    expect(paths(result).sort()).toEqual([bundlePath(named), bundlePath(bare)].sort());
    expect(existsSync(join(root, bundlePath(bare)))).toBe(false);
  });

  it('HK-2: removes the checkpoint refs of closed changes, keeps those of open ones, and keeps a ref with no bundle until it is past ledger_keep_days', () => {
    const root = project();
    bundle(root, 1, { status: 'active', closedAgo: 0 });
    bundle(root, 2, { closedAgo: 1 * DAY });
    const removedRefs: string[] = [];
    const store: CheckpointRefStore = {
      list: () => [
        { ref: `refs/paqad/checkpoints/${ulid(1)}/planning`, change: ulid(1) },
        { ref: `refs/paqad/checkpoints/${ulid(2)}/planning`, change: ulid(2) },
        { ref: `refs/paqad/checkpoints/${ulid(3)}/review`, change: ulid(3) },
        {
          ref: `refs/paqad/checkpoints/${OLD_CHANGE}/review`,
          change: OLD_CHANGE,
          committed_at: NOW - 91 * DAY,
        },
        {
          ref: `refs/paqad/checkpoints/${OLD_RECENT}/review`,
          change: OLD_RECENT,
          committed_at: NOW - 10 * DAY,
        },
      ],
      remove: (_root, ref) => {
        removedRefs.push(ref);
        return true;
      },
    };
    const result = runPrune(root, opts({ checkpoints: store }));
    expect(removedRefs).toEqual([
      `refs/paqad/checkpoints/${OLD_CHANGE}/review`,
      `refs/paqad/checkpoints/${ulid(2)}/planning`,
    ]);
    expect(result.counts.checkpoint_refs).toBe(2);
  });
});

describe('housekeeping across git work trees (HK-2, RES-7)', () => {
  function refStore(changes: string[], removed: string[]): CheckpointRefStore {
    return {
      list: () =>
        changes.map((change) => ({
          ref: `refs/paqad/checkpoints/${change}/planning`,
          change,
          committed_at: NOW - 400 * DAY,
        })),
      remove: (_root, ref) => {
        removed.push(ref);
        return true;
      },
    };
  }

  it('AC-13 HK-2: keeps the refs of a change open or paused in another work tree and removes the refs of one closed there', () => {
    const root = project();
    const other = project();
    bundle(other, 1, { status: 'active', closedAgo: 0 });
    bundle(other, 2, { status: 'paused', closedAgo: 0 });
    bundle(other, 3, { closedAgo: 1 * DAY });
    const removed: string[] = [];
    const result = runPrune(
      root,
      opts({
        checkpoints: refStore([ulid(1), ulid(2), ulid(3)], removed),
        worktrees: () => ({ roots: [other], unreadable: [] }),
      }),
    );
    expect(result.status).toBe('done');
    expect(removed).toEqual([`refs/paqad/checkpoints/${ulid(3)}/planning`]);
  });

  it('AC-13 HK-2: keeps every ref with no bundle when git cannot list the work trees or one cannot be read', () => {
    const root = project();
    bundle(root, 2, { closedAgo: 1 * DAY });
    for (const worktrees of [() => null, () => ({ roots: [], unreadable: ['/gone/work-tree'] })]) {
      const removed: string[] = [];
      runPrune(root, opts({ checkpoints: refStore([OLD_CHANGE, ulid(2)], removed), worktrees }));
      expect(removed).toEqual([`refs/paqad/checkpoints/${ulid(2)}/planning`]);
    }
  });

  it('AC-13: removes nothing while a lane runs in another work tree', () => {
    const root = project();
    const other = project();
    const running = bundle(other, 1, { status: 'active', closedAgo: 1_000 });
    session(other, 'ses-elsewhere', { ageMs: 0, beating: true, active: running });
    const old = session(root, 'ses-old', { ageMs: 60 * DAY });
    const removed: string[] = [];
    const result = runPrune(
      root,
      opts({
        checkpoints: refStore([ulid(1)], removed),
        worktrees: () => ({ roots: [other], unreadable: [] }),
      }),
    );
    expect(result.status).toBe('blocked');
    expect(result.reason).toContain(`change ${running} is running in session ses-elsewhere`);
    expect(result.reason).toContain(`in the work tree ${other}`);
    expect(removed).toEqual([]);
    for (const file of old) expect(existsSync(file)).toBe(true);
  });
});

describe('housekeeping budget, lock and schedule (HK-1)', () => {
  it('AC-14: stops past the 2 s budget on an injected clock and the next run resumes where it stopped', () => {
    const root = project();
    for (const id of ['ses-a', 'ses-b']) session(root, id, { ageMs: 60 * DAY });
    const all = paths(planPrune(root, opts()));
    expect(all).toHaveLength(6);
    const tick = (step: number) => {
      let at = 0;
      return () => {
        const now = at;
        at += step;
        return now;
      };
    };
    const first = runPrune(root, opts({ origin: 'housekeeping', clock: tick(700) }));
    expect(first.status).toBe('stopped');
    expect(paths(first)).toEqual(all.slice(0, 2));
    expect(first.remaining).toBe(4);
    const second = runPrune(root, opts({ origin: 'housekeeping', clock: tick(1) }));
    expect(second.status).toBe('done');
    expect(paths(second)).toEqual(all.slice(2));
    const log = readFileSync(join(root, '.paqad/logs/housekeeping.log'), 'utf8').trim().split('\n');
    expect(log[0]).toMatch(/ housekeeping: stopped session_files=2 /u);
    expect(log[1]).toMatch(/ housekeeping: done session_files=4 /u);
  });

  it('AC-14: a second session start the same day does not run housekeeping', () => {
    const root = project();
    const spawned: WorkerCommand[] = [];
    const deps = (now: number) => ({
      now: () => now,
      env: {},
      spawnWorker: (worker: WorkerCommand) => spawned.push(worker),
    });
    expect(scheduleHousekeeping(root, '/cli.js', deps(NOW))).toEqual({ started: true });
    expect(scheduleHousekeeping(root, '/cli.js', deps(NOW + 60_000))).toEqual({
      started: false,
      reason: 'debounced',
    });
    expect(spawned).toHaveLength(1);
    expect(spawned[0]).toEqual({
      modulePath: '/cli.js',
      args: ['prune', '--housekeeping', '--project-root', root],
    });
    expect(
      scheduleHousekeeping(root, '/cli.js', deps(NOW + HOUSEKEEPING_INTERVAL_MS + 1_000)),
    ).toEqual({ started: true });
  });

  it('AC-15: a second run while the lock is held removes nothing and exits cleanly, and so does the heartbeat sweep', () => {
    const root = project();
    const old = session(root, 'ses-old', { ageMs: 60 * DAY });
    write(root, '.paqad/session/hud/ses-gone.live', '{}', 10 * 60_000);
    const lock = takeHousekeepingLock(root);
    expect(lock).not.toBeNull();
    try {
      const result = runPrune(root, opts());
      expect(result.status).toBe('busy');
      expect(result.reason).toContain('holds the lock');
      expect(result.items).toEqual([]);
      expect(sweepGoneHeartbeats(root, 'ses-own', NOW, LIVENESS)).toEqual([]);
    } finally {
      lock!.release();
    }
    for (const file of old) expect(existsSync(file)).toBe(true);
    expect(sweepGoneHeartbeats(root, 'ses-own', NOW, LIVENESS)).toEqual(['ses-gone.live']);
  });

  it('AC-19: with housekeeping.enabled false, session start neither spawns nor removes anything', () => {
    const root = project();
    const old = session(root, 'ses-old', { ageMs: 60 * DAY });
    const env = { PAQAD_HOUSEKEEPING_ENABLED: 'false' };
    const spawned: WorkerCommand[] = [];
    expect(
      scheduleHousekeeping(root, '/cli.js', {
        now: () => NOW,
        env,
        spawnWorker: (worker) => spawned.push(worker),
      }),
    ).toEqual({ started: false, reason: 'disabled' });
    expect(spawned).toEqual([]);
    const result = runPrune(root, {
      ...opts({ origin: 'housekeeping', env }),
      settings: undefined,
    });
    expect(result.status).toBe('disabled');
    for (const file of old) expect(existsSync(file)).toBe(true);
  });

  it('HK-4: reads the settings from paqad.yaml, then .paqad/.config, then PAQAD_* env', () => {
    const root = project();
    expect(resolveHousekeepingSettings(root, {})).toEqual(DEFAULTS);
    write(
      root,
      '.paqad/configs/paqad.yaml',
      'schema_version: 1\nhousekeeping:\n  session_keep_days: 7\n  ledger_keep_days: 30\n',
    );
    write(root, '.paqad/.config', 'housekeeping_ledger_keep_days=45\n');
    expect(
      resolveHousekeepingSettings(root, { PAQAD_HOUSEKEEPING_LEDGER_KEEP_CHANGES: '10' }),
    ).toEqual({
      enabled: true,
      sessionKeepDays: 7,
      ledgerKeepDays: 45,
      ledgerKeepChanges: 10,
      prunesBundles: true,
    });
    expect(
      resolveHousekeepingSettings(root, { PAQAD_HOUSEKEEPING_SESSION_KEEP_DAYS: '-3' })
        .sessionKeepDays,
    ).toBe(14);
  });

  it('AC-19: with the enterprise evidence ledger on and no explicit ledger setting, bundles stay', () => {
    const root = project();
    for (let index = 0; index < 50; index += 1) bundle(root, index, { closedAgo: 100 * DAY });
    const oldest = bundle(root, 50, { closedAgo: 400 * DAY });
    const ledgerOnly = { PAQAD_ENTERPRISE_EVIDENCE_LEDGER: 'true' };
    const ledgerAndLimit = { ...ledgerOnly, PAQAD_HOUSEKEEPING_LEDGER_KEEP_DAYS: '90' };
    expect(resolveHousekeepingSettings(root, ledgerOnly).prunesBundles).toBe(false);
    const kept = runPrune(root, { ...opts({ env: ledgerOnly }), settings: undefined });
    expect(kept.counts.bundles).toBe(0);
    expect(existsSync(join(root, bundlePath(oldest)))).toBe(true);
    expect(resolveHousekeepingSettings(root, ledgerAndLimit).prunesBundles).toBe(true);
    const pruned = runPrune(root, { ...opts({ env: ledgerAndLimit }), settings: undefined });
    expect(paths(pruned)).toEqual([bundlePath(oldest)]);
  });
});
