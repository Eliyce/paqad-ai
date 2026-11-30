import { execFileSync } from 'node:child_process';
import {
  chmodSync,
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

import { afterEach, describe, expect, it, vi } from 'vitest';

import type { WorkerCommand } from '@/background/types.js';
import { PATHS } from '@/core/constants/paths.js';
import { resolveHousekeepingSettings, type HousekeepingSettings } from '@/core/framework-config.js';
import { takeHousekeepingLock } from '@/core/fs/paqad-remove.js';
import { seedFeatureRecord } from '@/feature-evidence/feature-record.js';
import { appendFeatureStageRow } from '@/feature-evidence/stage-ledger.js';
import {
  HOUSEKEEPING_INTERVAL_MS,
  NO_CHECKPOINT_REFS,
  gitOtherWorktrees,
  housekeepingWorker,
  planPrune,
  runPrune,
  scheduleHousekeeping,
  type CheckpointRefStore,
  type PruneRunOptions,
  type WorktreeProbe,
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

describe('finding the other git work trees on every platform (HK-2, RES-7)', () => {
  type Answers = Record<string, { ok: boolean; stdout: string }>;

  function probe(platform: NodeJS.Platform, answers: Answers, disk: Record<string, string>) {
    const calls: string[] = [];
    const fake: WorktreeProbe = {
      platform,
      git: (_root, args) => {
        calls.push(args.join(' '));
        return answers[args.join(' ')] ?? { ok: false, stdout: '' };
      },
      realPath: (path) => {
        const key = path.replaceAll('\\', '/');
        const found = disk[platform === 'win32' ? key.toLowerCase() : key];
        if (found === undefined) return null;
        return path.includes('~') ? found : path;
      },
    };
    return { fake, calls };
  }

  const WINDOWS_DISK: Record<string, string> = {
    'c:/users/runner~1/proj/app': 'C:\\Users\\RunnerAdmin\\proj\\app',
    'c:/users/runneradmin/proj': 'C:\\Users\\RunnerAdmin\\proj',
    'c:/users/runneradmin/sib': 'C:\\Users\\RunnerAdmin\\sib',
  };
  const INSIDE = { ok: true, stdout: 'true\n' };

  it('RES-7 AC-13: reads Windows porcelain output with forward slashes and another case as the same work tree', () => {
    const porcelain = [
      'worktree c:/users/runneradmin/proj',
      'HEAD 0123',
      'branch refs/heads/main',
      '',
      'worktree c:/users/runneradmin/sib',
      'HEAD 4567',
      'detached',
      '',
      'worktree D:/gone',
      'HEAD 89ab',
      '',
      'worktree C:/repo.git',
      'bare',
      '',
      'worktree C:/old',
      'prunable gitdir file points to non-existent location',
      '',
    ].join('\0');
    const { fake } = probe(
      'win32',
      {
        'rev-parse --is-inside-work-tree': INSIDE,
        'rev-parse --show-toplevel': { ok: true, stdout: 'C:/Users/runneradmin/proj\n' },
        'worktree list --porcelain -z': { ok: true, stdout: porcelain },
      },
      WINDOWS_DISK,
    );
    expect(gitOtherWorktrees('C:\\Users\\RUNNER~1\\proj\\app', fake)).toEqual({
      roots: ['C:/users/runneradmin/sib/app'],
      unreadable: ['D:/gone'],
    });
  });

  it('RES-7: falls back to the line porcelain with CRLF endings when git has no -z for worktree list', () => {
    const { fake, calls } = probe(
      'win32',
      {
        'rev-parse --is-inside-work-tree': INSIDE,
        'rev-parse --show-toplevel': { ok: true, stdout: 'C:/Users/runneradmin/proj\n' },
        'worktree list --porcelain': {
          ok: true,
          stdout: 'worktree C:/Users/RunnerAdmin/proj\r\n\r\nworktree C:/Users/runneradmin/sib\r\n',
        },
      },
      WINDOWS_DISK,
    );
    expect(gitOtherWorktrees('C:/Users/runneradmin/proj', fake)).toEqual({
      roots: ['C:/Users/runneradmin/sib'],
      unreadable: [],
    });
    expect(calls).toContain('worktree list --porcelain -z');
  });

  it('RES-7: keeps case apart on a case-sensitive platform', () => {
    const { fake } = probe(
      'linux',
      {
        'rev-parse --is-inside-work-tree': INSIDE,
        'rev-parse --show-toplevel': { ok: true, stdout: '/work/proj\n' },
        'worktree list --porcelain -z': {
          ok: true,
          stdout: 'worktree /work/proj\0\0worktree /Work/Proj\0\0',
        },
      },
      { '/work/proj': '/work/proj', '/Work/Proj': '/Work/Proj' },
    );
    expect(gitOtherWorktrees('/work/proj', fake)).toEqual({
      roots: ['/Work/Proj'],
      unreadable: [],
    });
  });

  it('RES-7: outside a git work tree there is no other work tree', () => {
    for (const inside of [
      { ok: false, stdout: '' },
      { ok: true, stdout: 'false\n' },
    ]) {
      const { fake } = probe(
        'linux',
        { 'rev-parse --is-inside-work-tree': inside },
        { '/work/proj': '/work/proj' },
      );
      expect(gitOtherWorktrees('/work/proj', fake)).toEqual({ roots: [], unreadable: [] });
    }
  });

  it('RES-7: a project folder that cannot be resolved leaves the owners unknown', () => {
    expect(gitOtherWorktrees(join(project(), 'gone'))).toBeNull();
  });

  it('RES-7: does not know the owners when the top level, the project or the list cannot be read', () => {
    const top = { ok: true, stdout: 'C:/Users/runneradmin/proj\n' };
    const cases: Array<{ root: string; answers: Answers }> = [
      { root: 'C:/Users/runneradmin/proj', answers: { 'rev-parse --is-inside-work-tree': INSIDE } },
      {
        root: 'C:/Users/runneradmin/missing',
        answers: { 'rev-parse --is-inside-work-tree': INSIDE, 'rev-parse --show-toplevel': top },
      },
      {
        root: 'C:/Users/runneradmin/sib',
        answers: { 'rev-parse --is-inside-work-tree': INSIDE, 'rev-parse --show-toplevel': top },
      },
      {
        root: 'D:/proj',
        answers: { 'rev-parse --is-inside-work-tree': INSIDE, 'rev-parse --show-toplevel': top },
      },
      {
        root: 'C:/Users/runneradmin/proj',
        answers: { 'rev-parse --is-inside-work-tree': INSIDE, 'rev-parse --show-toplevel': top },
      },
    ];
    const disk = { ...WINDOWS_DISK, 'd:/proj': 'D:\\proj' };
    for (const { root, answers } of cases) {
      expect(gitOtherWorktrees(root, probe('win32', answers, disk).fake)).toBeNull();
    }
  });

  it('RES-7: finds a real sibling work tree through git and the native real path', () => {
    const main = project();
    git(main, 'init', '-q');
    git(
      main,
      '-c',
      'user.email=t@example.com',
      '-c',
      'user.name=T',
      'commit',
      '-q',
      '--allow-empty',
      '-m',
      'first',
    );
    const sibling = join(project(), 'sibling');
    git(main, 'worktree', 'add', '-q', '-b', 'sibling', sibling);
    expect(gitOtherWorktrees(main)).toEqual({
      roots: [realpathSync.native(sibling).replaceAll('\\', '/')],
      unreadable: [],
    });
  });
});

describe('the housekeeping worker never holds the project folder (HK-1)', () => {
  it('AC-14: spawns prune with a working directory outside the project and the project root passed in full', () => {
    const root = project();
    const worker = housekeepingWorker(root, '/cli.js');
    expect(worker.cwd).toBe(tmpdir());
    expect(worker.cwd!.startsWith(root)).toBe(false);
    expect(worker.args).toEqual([
      'prune',
      '--housekeeping',
      '--project-root',
      root.replaceAll('\\', '/'),
    ]);
  });
});

describe('housekeeping at its edges (HK-2, HK-3, RES-7)', () => {
  const refOf = (change: string) => `refs/paqad/checkpoints/${change}/planning`;

  function store(changes: string[], remove: (ref: string) => boolean): CheckpointRefStore {
    return {
      list: () => changes.map((change) => ({ ref: refOf(change), change })),
      remove: (_root, ref) => remove(ref),
    };
  }

  it('HK-3: session folders are skipped, unsafe names are refused, and a live session keeps its files', () => {
    const root = project();
    mkdirSync(join(root, '.paqad/session/hud/ses-dir.d'), { recursive: true });
    write(root, '.paqad/session/hud/.hidden.json', '{}', 60 * DAY);
    write(root, '.paqad/session/plugin-active.d/bad name', '{}', 60 * DAY);
    const live = session(root, 'ses-live', { ageMs: 60 * DAY, beating: true });
    const plan = planPrune(root, { now: () => NOW, env: {}, liveness: LIVENESS });
    expect(plan.blocked).toBeNull();
    expect(plan.refused).toEqual(
      expect.arrayContaining([
        { path: '.paqad/session/hud/.hidden.json', reason: 'unsafe-session-id' },
        { path: '.paqad/session/plugin-active.d/bad name', reason: 'unsafe-session-id' },
      ]),
    );
    expect(paths(plan).some((path) => path.includes('ses-dir.d'))).toBe(false);
    expect(paths(plan).some((path) => path.includes('ses-live'))).toBe(false);
    for (const file of live) expect(existsSync(file)).toBe(true);
  });

  it('HK-2: a file named like a change is ignored and a change folder with no record counts as open', () => {
    const root = project();
    write(root, `.paqad/ledger/feature-evidence/change-x-${ulid(1)}`, 'not a folder');
    mkdirSync(join(root, `.paqad/ledger/feature-evidence/change-y-${ulid(2)}`), {
      recursive: true,
    });
    const removed: string[] = [];
    const result = runPrune(
      root,
      opts({
        checkpoints: store([ulid(2)], (ref) => removed.push(ref) > 0),
        worktrees: () => ({ roots: [], unreadable: [] }),
      }),
    );
    expect(result.status).toBe('done');
    expect(removed).toEqual([]);
  });

  it('AC-13: changes held by sessions that are gone do not block, and a stage another session started does', () => {
    const root = project();
    const first = bundle(root, 1, { status: 'active', closedAgo: 0 });
    const second = bundle(root, 2, { status: 'active', closedAgo: 0 });
    session(root, 'ses-b', { ageMs: 0, active: second });
    session(root, 'ses-a', { ageMs: 0, active: first });
    expect(planPrune(root, opts()).blocked).toBeNull();
    appendFeatureStageRow(root, 'ses-other', first, { kind: 'stage_start', stage: 'planning' });
    expect(planPrune(root, opts()).blocked).toBe(
      `a lane is running: the planning stage of change ${first} is running`,
    );
  });

  it('HK-2: a ref whose change id holds no ULID time is kept', () => {
    const root = project();
    const removed: string[] = [];
    runPrune(
      root,
      opts({
        checkpoints: store(['lowercase-ulid-0000000000', '01ABC'], (ref) => removed.push(ref) > 0),
        worktrees: () => ({ roots: [], unreadable: [] }),
      }),
    );
    expect(removed).toEqual([]);
    expect(NO_CHECKPOINT_REFS.remove(root, refOf(ulid(1)))).toBe(false);
  });

  it('HK-2: a ref git will not delete is named as kept', () => {
    const root = project();
    bundle(root, 1);
    const result = runPrune(root, opts({ checkpoints: store([ulid(1)], () => false) }));
    expect(result.status).toBe('done');
    expect(result.refused).toContainEqual({ path: refOf(ulid(1)), reason: 'ref-kept' });
  });

  it('AC-15: a run that loses its lock part way stops and leaves the rest for next time', () => {
    const root = project();
    bundle(root, 1);
    bundle(root, 2);
    const lockDir = join(root, PATHS.HOUSEKEEPING_LOCK);
    const result = runPrune(
      root,
      opts({
        checkpoints: store([ulid(1), ulid(2)], () => {
          rmSync(lockDir, { recursive: true, force: true });
          return true;
        }),
      }),
    );
    const refs = result.items.filter((item) => item.kind === 'checkpoint-ref');
    expect(result.status).toBe('stopped');
    expect(result.reason).toEqual(expect.any(String));
    expect(refs).toHaveLength(1);
    expect(result.remaining).toBe(1);
  });

  it('HK-5: a plan that throws stops the run with the error as its reason', () => {
    const root = project();
    for (const thrown of [new Error('list broke'), 'plain failure']) {
      const result = runPrune(
        root,
        opts({
          checkpoints: {
            list: () => {
              throw thrown;
            },
            remove: () => false,
          },
        }),
      );
      expect(result).toMatchObject({ status: 'stopped', items: [] });
      expect(result.reason).toBe(thrown instanceof Error ? 'list broke' : 'plain failure');
    }
  });

  it('HK-5: a project with no .paqad/ folder prunes nothing and gets no log', () => {
    const root = project();
    rmSync(join(root, '.paqad'), { recursive: true });
    expect(runPrune(root, opts())).toMatchObject({ status: 'done', items: [] });
    expect(planPrune(root, opts())).toEqual({ blocked: null, items: [], refused: [], bytes: 0 });
    expect(existsSync(join(root, '.paqad'))).toBe(false);
  });

  it('AC-13: a repository whose index git cannot read blocks the run', () => {
    const root = project();
    git(root, 'init', '-q');
    writeFileSync(join(root, '.git', 'index'), 'not an index');
    const result = runPrune(root, opts());
    expect(result.status).toBe('blocked');
    expect(result.reason).toBe('git could not list the tracked files under .paqad/');
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'AC-16: a closed bundle paqad cannot read is refused and stays',
    () => {
      const root = project();
      const dir = bundle(root, 1);
      const path = join(root, bundlePath(dir));
      mkdirSync(join(path, 'sealed'));
      chmodSync(join(path, 'sealed'), 0o000);
      try {
        const result = runPrune(root, opts({ settings: { ...DEFAULTS, ledgerKeepChanges: 0 } }));
        expect(result.refused).toContainEqual({ path: bundlePath(dir), reason: 'unreadable' });
        expect(existsSync(path)).toBe(true);
      } finally {
        chmodSync(join(path, 'sealed'), 0o755);
      }
    },
  );

  it('AC-14: with no injected clock, env or spawner, session start spawns the real worker outside the project', async () => {
    const root = project();
    const script = join(project(), 'worker.mjs');
    writeFileSync(
      script,
      [
        "import { writeFileSync } from 'node:fs';",
        "import { join } from 'node:path';",
        'const root = process.argv[process.argv.length - 1];',
        "writeFileSync(join(root, 'worker.json'), JSON.stringify({ cwd: process.cwd(), args: process.argv.slice(2) }));",
      ].join('\n'),
    );
    const saved = process.env.PAQAD_HOUSEKEEPING_ENABLED;
    delete process.env.PAQAD_HOUSEKEEPING_ENABLED;
    try {
      expect(scheduleHousekeeping(root, script)).toEqual({ started: true });
    } finally {
      if (saved !== undefined) process.env.PAQAD_HOUSEKEEPING_ENABLED = saved;
    }
    const out = join(root, 'worker.json');
    await vi.waitFor(() => expect(existsSync(out)).toBe(true), { timeout: 10_000, interval: 50 });
    await vi.waitFor(() => expect(readFileSync(out, 'utf8')).not.toBe(''), { timeout: 5_000 });
    const seen = JSON.parse(readFileSync(out, 'utf8')) as { cwd: string; args: string[] };
    expect(realpathSync(seen.cwd)).toBe(realpathSync(tmpdir()));
    expect(seen.args.slice(0, 2)).toEqual(['prune', '--housekeeping']);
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
      args: ['prune', '--housekeeping', '--project-root', root.replaceAll('\\', '/')],
      cwd: tmpdir(),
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
