import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { PATHS } from '@/core/constants/paths.js';
import type { SessionLedgerRow } from '@/session-ledger/ledger.js';
import {
  GIT_CHECKPOINT_REFS,
  checkpointRefName,
  countingCheckpointRow,
  diffSinceCheckpoint,
  listCheckpoints,
  readCheckpoint,
  removeChangeCheckpoints,
  removeCheckpointRef,
  writeCheckpoint,
} from '@/stage-evidence/checkpoint.js';

type FakeResult = { exitCode: number; stdout: string; stderr: string; timedOut: boolean };

const control = vi.hoisted(() => ({
  rule: null as null | ((args: readonly string[]) => FakeResult | undefined),
}));

vi.mock('execa', async (importOriginal) => {
  const real = await importOriginal<typeof import('execa')>();
  const execaSync = (file: string, args: readonly string[], options: object) =>
    control.rule?.(args) ?? real.execaSync(file, [...args], options);
  return { ...real, execaSync };
});

const CHANGE = '01M8NKSK002DYKK3BMQB1FB286';
const roots: string[] = [];
const savedEnv = { TMPDIR: process.env.TMPDIR, TEMP: process.env.TEMP, TMP: process.env.TMP };

afterEach(() => {
  control.rule = null;
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true });
});

function git(root: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();
}

function tempDir(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'paqad-checkpoint-edge-')));
  roots.push(root);
  return root;
}

function repo(): string {
  const root = tempDir();
  git(root, 'init', '-q');
  git(root, 'config', 'user.email', 't@example.com');
  git(root, 'config', 'user.name', 'Test');
  git(root, 'config', 'commit.gpgsign', 'false');
  mkdirSync(join(root, '.paqad'), { recursive: true });
  writeFileSync(join(root, '.gitignore'), '.paqad/\n');
  writeFileSync(join(root, 'a.txt'), 'a\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'first');
  return root;
}

function checkpointLog(root: string): string {
  const path = join(root, PATHS.CHECKPOINT_LOG);
  return existsSync(path) ? readFileSync(path, 'utf8') : '';
}

function failWhen(command: string, result: Partial<FakeResult>): void {
  control.rule = (args) =>
    args.includes(command)
      ? { exitCode: 1, stdout: '', stderr: '', timedOut: false, ...result }
      : undefined;
}

function skipOf(root: string, clock?: () => number) {
  const result = writeCheckpoint(root, {
    change: CHANGE,
    stage: 'planning',
    ...(clock ? { clock } : {}),
  });
  expect(result.written).toBe(false);
  return result as Extract<typeof result, { written: false }>;
}

describe('a checkpoint that git cannot finish is skipped and named (RES-1, AC-21)', () => {
  it('AC-21: each failing git step names itself and its first error line', () => {
    const root = repo();
    failWhen('add', { stderr: 'fatal: adding files failed\nmore detail\n' });
    expect(skipOf(root)).toMatchObject({
      reason: 'git-failed',
      detail: 'git add: fatal: adding files failed',
    });
    failWhen('write-tree', {});
    expect(skipOf(root)).toMatchObject({ reason: 'git-failed', detail: 'git write-tree: failed' });
    failWhen('commit-tree', { exitCode: 0, stdout: 'not a commit id\n' });
    expect(skipOf(root)).toMatchObject({ reason: 'git-failed', detail: 'git commit-tree: failed' });
    failWhen('update-ref', { stderr: 'fatal: cannot lock ref\n' });
    expect(skipOf(root)).toMatchObject({
      reason: 'git-failed',
      detail: 'git update-ref: fatal: cannot lock ref',
    });
    failWhen('update-ref', {});
    expect(skipOf(root).detail).toBe('git update-ref: failed');
    expect(listCheckpoints(root)).toEqual([]);
    expect(checkpointLog(root)).toContain(
      'skipped (git-failed) git add: fatal: adding files failed',
    );
  });

  it('AC-21: a git call that throws is a failed step, whatever it throws', () => {
    const root = repo();
    control.rule = (args) => {
      if (args.includes('ls-files')) throw new Error('spawn git EACCES');
      return undefined;
    };
    expect(skipOf(root).detail).toBe('git ls-files: spawn git EACCES');
    control.rule = (args) => {
      if (args.includes('ls-files')) throw 'bare string';
      return undefined;
    };
    expect(skipOf(root).detail).toBe('git ls-files: bare string');
  });

  it('AC-21: a git step that times out and a deadline used up between steps are both an overrun', () => {
    const root = repo();
    failWhen('write-tree', { timedOut: true });
    expect(skipOf(root)).toMatchObject({
      reason: 'overran',
      detail: 'git write-tree passed the 5000 ms limit',
    });
    failWhen('update-ref', { timedOut: true });
    expect(skipOf(root).reason).toBe('overran');

    let now = 0;
    control.rule = (args) => {
      if (args.includes('ls-files')) now += 10_000;
      return undefined;
    };
    expect(skipOf(root, () => now)).toMatchObject({
      reason: 'overran',
      detail: 'git add passed the 5000 ms limit',
    });
    now = 0;
    control.rule = (args) => {
      if (args.includes('commit-tree')) now += 10_000;
      return undefined;
    };
    expect(skipOf(root, () => now)).toMatchObject({
      reason: 'overran',
      detail: 'the checkpoint passed the 5000 ms limit',
    });
    expect(listCheckpoints(root)).toEqual([]);
  });

  it('AC-21: a checkpoint over the 500 ms budget is written and the overrun is logged', () => {
    const root = repo();
    let now = 0;
    control.rule = (args) => {
      if (args.includes('commit-tree')) now += 600;
      return undefined;
    };
    const result = writeCheckpoint(root, { change: CHANGE, stage: 'planning', clock: () => now });
    expect(result).toMatchObject({ written: true, elapsed_ms: 600 });
    expect(checkpointLog(root)).toContain('took 600 ms, over the 500 ms budget');
  });

  it('AC-21: a scratch folder that cannot be made skips the checkpoint and the diff', () => {
    const root = repo();
    const first = writeCheckpoint(root, { change: CHANGE, stage: 'planning' });
    expect(first.written).toBe(true);
    const missing = join(root, 'no-such-temp');
    process.env.TMPDIR = missing;
    process.env.TEMP = missing;
    process.env.TMP = missing;
    expect(skipOf(root)).toMatchObject({ reason: 'git-failed' });
    expect(diffSinceCheckpoint(root, (first as { commit: string }).commit)).toBeNull();
  });

  it('AC-21: a change id or stage that cannot name a ref is skipped, with no log outside a paqad project', () => {
    const plain = tempDir();
    const result = writeCheckpoint(plain, { change: 'not-a-ulid', stage: 'planning' });
    expect(result).toMatchObject({ written: false, reason: 'invalid-ref' });
    expect(existsSync(join(plain, PATHS.AGENCY_DIR))).toBe(false);
    const root = repo();
    expect(writeCheckpoint(root, { change: CHANGE, stage: 'no-such-stage' })).toMatchObject({
      written: false,
      reason: 'invalid-ref',
    });
    expect(checkpointLog(root)).toContain('skipped (invalid-ref)');
  });
});

describe('checkpoint edges of the repository itself (RES-1, RES-7)', () => {
  it('RES-1: a repository with no index file still gets a checkpoint of its files', () => {
    const root = repo();
    rmSync(join(root, '.git', 'index'));
    const result = writeCheckpoint(root, { change: CHANGE, stage: 'planning' });
    expect(result.written).toBe(true);
    expect(existsSync(join(root, '.git', 'index'))).toBe(false);
    const commit = (result as { commit: string }).commit;
    expect(git(root, 'ls-tree', '-r', '--name-only', commit).split('\n')).toContain('a.txt');
  });

  it('RES-5: the diff since a checkpoint is null for a bad id, outside git and for an unknown commit', () => {
    const root = repo();
    expect(diffSinceCheckpoint(root, 'HEAD')).toBeNull();
    expect(diffSinceCheckpoint(tempDir(), 'a'.repeat(40))).toBeNull();
    expect(diffSinceCheckpoint(root, 'a'.repeat(40))).toBeNull();
  });

  it('RES-7: listing, reading and removing refuse bad names, a missing repository and a failed listing', () => {
    const root = repo();
    const plain = tempDir();
    expect(listCheckpoints(root, 'not-a-ulid')).toEqual([]);
    expect(listCheckpoints(plain)).toEqual([]);
    expect(readCheckpoint(root, 'not-a-ulid', 'planning')).toBeNull();
    expect(readCheckpoint(plain, CHANGE, 'planning')).toBeNull();
    expect(removeCheckpointRef(plain, checkpointRefName(CHANGE, 'planning'))).toBe(false);
    expect(removeChangeCheckpoints(plain, CHANGE)).toEqual([]);
    expect(writeCheckpoint(root, { change: CHANGE, stage: 'planning' }).written).toBe(true);
    failWhen('for-each-ref', {});
    expect(listCheckpoints(root)).toEqual([]);
  });

  it('RES-7: a ref that names no commit is listed with no commit time', () => {
    const root = repo();
    const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], {
      cwd: root,
      input: 'loose\n',
      encoding: 'utf8',
    }).trim();
    git(root, 'update-ref', checkpointRefName(CHANGE, 'planning'), blob);
    expect(GIT_CHECKPOINT_REFS.list(root)).toEqual([
      { ref: checkpointRefName(CHANGE, 'planning'), change: CHANGE },
    ]);
    expect(GIT_CHECKPOINT_REFS.remove(root, checkpointRefName(CHANGE, 'planning'))).toBe(true);
    expect(GIT_CHECKPOINT_REFS.list(root)).toEqual([]);
  });
});

describe('the stage row a checkpoint counts for (RES-2)', () => {
  const row = (stage: string, checkpoint?: string): SessionLedgerRow =>
    ({ kind: 'stage_end', stage, ...(checkpoint ? { checkpoint } : {}) }) as SessionLedgerRow;

  it('RES-2: picks the latest end row of the stage that names the ref commit, and none otherwise', () => {
    const match = row('planning', 'c1');
    const rows = [row('planning', 'c0'), match, row('planning'), row('specification', 'c1')];
    expect(countingCheckpointRow(rows, 'planning', 'c1')).toBe(match);
    expect(countingCheckpointRow(rows, 'planning', 'c9')).toBeNull();
    expect(countingCheckpointRow(rows, 'planning', null)).toBeNull();
    expect(
      countingCheckpointRow(
        [{ kind: 'stage_start', stage: 'planning', checkpoint: 'c1' } as SessionLedgerRow],
        'planning',
        'c1',
      ),
    ).toBeNull();
  });
});
