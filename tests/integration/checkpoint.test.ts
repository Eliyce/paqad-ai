import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { PATHS } from '@/core/constants/paths.js';
import { seedFeatureRecord, updateFeatureRecord } from '@/feature-evidence/feature-record.js';
import { runPrune } from '@/feature-evidence/housekeeping.js';
import { featureChangeKey } from '@/feature-evidence/paths.js';
import {
  closeActiveFeature,
  currentFeature,
  openFeatureChange,
  readFeatureStageUnit,
} from '@/feature-evidence/stage-ledger.js';
import { persistLedgerSessionId } from '@/rag-ledger/session.js';
import {
  CHECKPOINT_MAX_UNTRACKED_BYTES,
  GIT_CHECKPOINT_REFS,
  checkpointRefName,
  listCheckpoints,
  readCheckpoint,
  removeCheckpointRef,
  writeCheckpoint,
} from '@/stage-evidence/checkpoint.js';
import { recordMarkedStage } from '@/stage-evidence/live-writer.js';

const CHANGE = '01M8NKSK002DYKK3BMQB1FB286';
const OTHER = '01M8NKSK002DYKK3BMQB1FB287';
const SES = 'ses-checkpoint';
const DAY_MS = 24 * 60 * 60 * 1000;
const roots: string[] = [];

afterEach(() => {
  while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true });
});

function git(root: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();
}

function gitStatus(root: string, ...args: string[]): number {
  try {
    execFileSync('git', args, { cwd: root, stdio: 'ignore' });
    return 0;
  } catch (error) {
    return (error as { status?: number }).status ?? 1;
  }
}

function tempDir(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'paqad-checkpoint-it-')));
  roots.push(root);
  return root;
}

function write(root: string, rel: string, body: string): void {
  writeFileSync(join(root, rel), body);
}

function repo(withCommit = true): string {
  const root = tempDir();
  git(root, 'init', '-q');
  git(root, 'config', 'user.email', 't@example.com');
  git(root, 'config', 'user.name', 'Test');
  git(root, 'config', 'commit.gpgsign', 'false');
  git(root, 'checkout', '-q', '-b', 'main');
  mkdirSync(join(root, '.paqad'), { recursive: true });
  write(root, '.gitignore', '.paqad/\n*.log\n');
  if (withCommit) {
    write(root, 'a.txt', 'a1\n');
    write(root, 'b.txt', 'b1\n');
    write(root, 'c.txt', 'c1\n');
    git(root, 'add', '-A');
    git(root, 'commit', '-q', '-m', 'first');
  }
  return root;
}

interface GitSnapshot {
  index: Buffer;
  head: string;
  branch: string;
  heads: string;
  stash: string;
  stashRef: string;
}

function snapshot(root: string): GitSnapshot {
  const gitDir = join(root, '.git');
  return {
    index: readFileSync(join(gitDir, 'index')),
    head: readFileSync(join(gitDir, 'HEAD'), 'utf8'),
    branch: git(root, 'rev-parse', 'HEAD'),
    heads: git(
      root,
      'for-each-ref',
      '--format=%(refname) %(objectname)',
      'refs/heads',
      'refs/tags',
    ),
    stash: git(root, 'stash', 'list'),
    stashRef: existsSync(join(gitDir, 'refs', 'stash')) ? git(root, 'rev-parse', 'refs/stash') : '',
  };
}

function treeFiles(root: string, commit: string): string[] {
  return git(root, 'ls-tree', '-r', '--name-only', commit).split('\n').filter(Boolean);
}

function openChange(root: string, title = 'ORD-1 checkpoints'): string {
  const dir = openFeatureChange(root, SES, {
    adapter: 'claude-code',
    title,
    issue: 'ORD-1',
    lane: 'full',
  });
  persistLedgerSessionId(root, SES);
  return dir;
}

function endRows(root: string, dir: string, stage: string): Array<Record<string, unknown>> {
  return readFeatureStageUnit(root, dir).filter(
    (row) => row.kind === 'stage_end' && row.stage === stage,
  );
}

function checkpointLog(root: string): string {
  const path = join(root, PATHS.CHECKPOINT_LOG);
  return existsSync(path) ? readFileSync(path, 'utf8') : '';
}

describe('checkpoint writes leave the person’s git state alone (RES-1, RES-8, AC-20)', () => {
  it('AC-20: index bytes, HEAD, branch and stash stay identical; untracked files are in, ignored ones out', () => {
    const root = repo();
    write(root, 'c.txt', 'c-stashed\n');
    git(root, 'stash', 'push', '-q', '-m', 'keep me');
    write(root, 'a.txt', 'a-staged\n');
    git(root, 'add', 'a.txt');
    write(root, 'b.txt', 'b-unstaged\n');
    write(root, 'u.txt', 'untracked\n');
    write(root, 'debug.log', 'ignored\n');
    const before = snapshot(root);

    const result = writeCheckpoint(root, { change: CHANGE, stage: 'development' });

    expect(snapshot(root)).toEqual(before);
    expect(result.written).toBe(true);
    if (!result.written) return;
    expect(result.ref).toBe(`refs/paqad/checkpoints/${CHANGE}/development`);
    expect(git(root, 'rev-parse', result.ref)).toBe(result.commit);
    expect(git(root, 'rev-parse', `${result.commit}^`)).toBe(before.branch);
    expect(treeFiles(root, result.commit)).toEqual([
      '.gitignore',
      'a.txt',
      'b.txt',
      'c.txt',
      'u.txt',
    ]);
    expect(git(root, 'show', `${result.commit}:a.txt`)).toBe('a-staged');
    expect(git(root, 'show', `${result.commit}:b.txt`)).toBe('b-unstaged');
    expect(git(root, 'show', `${result.commit}:c.txt`)).toBe('c1');
    expect(git(root, 'status', '--porcelain')).toContain(' M b.txt');
    expect(git(root, 'diff', '--cached', '--name-only')).toBe('a.txt');
    expect(git(root, 'log', '--format=%H', 'main')).toBe(before.branch);
  });

  it('AC-20: the same tree on the same HEAD gives the same commit, so a retry writes nothing new', () => {
    const root = repo();
    write(root, 'u.txt', 'untracked\n');
    const first = writeCheckpoint(root, { change: CHANGE, stage: 'review' });
    const second = writeCheckpoint(root, { change: CHANGE, stage: 'review' });
    expect(first.written && second.written).toBe(true);
    if (first.written && second.written) expect(second.commit).toBe(first.commit);
  });

  it.skipIf(process.platform === 'win32')(
    'AC-20: the temp index is removed and no ref is written when write-tree fails',
    () => {
      const root = repo();
      write(root, 'u.txt', 'untracked\n');
      const before = snapshot(root);
      const bin = tempDir();
      const mark = join(bin, 'index-path');
      const realGit = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
      writeFileSync(
        join(bin, 'git'),
        [
          '#!/bin/sh',
          'for arg in "$@"; do',
          `  if [ "$arg" = "write-tree" ]; then printf '%s' "$GIT_INDEX_FILE" > '${mark}'; echo 'fatal: broken' >&2; exit 128; fi`,
          'done',
          `exec '${realGit}' "$@"`,
          '',
        ].join('\n'),
      );
      chmodSync(join(bin, 'git'), 0o755);
      const savedPath = process.env.PATH;
      process.env.PATH = `${bin}:${savedPath ?? ''}`;
      let result;
      try {
        result = writeCheckpoint(root, { change: CHANGE, stage: 'development' });
      } finally {
        process.env.PATH = savedPath;
      }
      expect(result).toMatchObject({ written: false, reason: 'git-failed' });
      const tempIndex = readFileSync(mark, 'utf8');
      expect(tempIndex).toContain('paqad-checkpoint-');
      expect(existsSync(tempIndex)).toBe(false);
      expect(existsSync(join(tempIndex, '..'))).toBe(false);
      expect(listCheckpoints(root)).toEqual([]);
      expect(snapshot(root)).toEqual(before);
      expect(checkpointLog(root)).toContain('skipped (git-failed) git write-tree: fatal: broken');
    },
  );

  it.skipIf(process.platform === 'win32')(
    'RES-1: the temp index lives in a fresh private folder only the owner can open',
    () => {
      const root = repo();
      const bin = tempDir();
      const mark = join(bin, 'mode');
      const realGit = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
      writeFileSync(
        join(bin, 'git'),
        [
          '#!/bin/sh',
          'for arg in "$@"; do',
          `  if [ "$arg" = "write-tree" ]; then ls -ld "$(dirname "$GIT_INDEX_FILE")" "$GIT_INDEX_FILE" > '${mark}'; fi`,
          'done',
          `exec '${realGit}' "$@"`,
          '',
        ].join('\n'),
      );
      chmodSync(join(bin, 'git'), 0o755);
      const savedPath = process.env.PATH;
      process.env.PATH = `${bin}:${savedPath ?? ''}`;
      try {
        expect(writeCheckpoint(root, { change: CHANGE, stage: 'planning' }).written).toBe(true);
      } finally {
        process.env.PATH = savedPath;
      }
      const [dirLine, fileLine] = readFileSync(mark, 'utf8').trim().split('\n');
      expect(dirLine).toMatch(/^drwx------/);
      expect(fileLine).toMatch(/\/paqad-checkpoint-[^/]+\/index$/);
      expect(process.env.GIT_INDEX_FILE).toBeUndefined();
    },
  );
});

describe('awkward repository states never block a stage end (RES-1, AC-21)', () => {
  function conflicted(root: string, mode: 'merge' | 'rebase'): void {
    git(root, 'checkout', '-q', '-b', 'side');
    write(root, 'a.txt', 'side\n');
    git(root, 'commit', '-q', '-am', 'side');
    git(root, 'checkout', '-q', 'main');
    write(root, 'a.txt', 'main\n');
    git(root, 'commit', '-q', '-am', 'main');
    if (mode === 'merge') {
      expect(gitStatus(root, 'merge', '-q', 'side')).not.toBe(0);
    } else {
      git(root, 'checkout', '-q', 'side');
      expect(gitStatus(root, 'rebase', '-q', 'main')).not.toBe(0);
    }
  }

  const cases: Array<[string, () => string, string | null]> = [
    ['no commits yet', () => repo(false), 'no-commits'],
    [
      'not a git repository',
      () => {
        const root = tempDir();
        mkdirSync(join(root, '.paqad'), { recursive: true });
        return root;
      },
      'not-a-git-repo',
    ],
    [
      'a merge in progress',
      () => {
        const root = repo();
        conflicted(root, 'merge');
        return root;
      },
      'operation-in-progress',
    ],
    [
      'a rebase in progress',
      () => {
        const root = repo();
        conflicted(root, 'rebase');
        return root;
      },
      'operation-in-progress',
    ],
    [
      'a held .git/index.lock',
      () => {
        const root = repo();
        writeFileSync(join(root, '.git', 'index.lock'), '');
        return root;
      },
      'index-locked',
    ],
    [
      'a detached HEAD',
      () => {
        const root = repo();
        git(root, 'checkout', '-q', '--detach');
        return root;
      },
      null,
    ],
  ];

  it.each(cases)(
    'AC-21: %s — the stage end is recorded with a logged warning and no half-written ref',
    (_label, setup, reason) => {
      const root = setup();
      const dir = openChange(root);
      const indexPath = join(root, '.git', 'index');
      const indexBefore = existsSync(indexPath) ? readFileSync(indexPath) : null;
      const headBefore = existsSync(join(root, '.git', 'HEAD'))
        ? readFileSync(join(root, '.git', 'HEAD'), 'utf8')
        : null;

      expect(
        recordMarkedStage(root, { sessionId: SES, stage: 'planning', phase: 'start' }).ok,
      ).toBe(true);
      expect(recordMarkedStage(root, { sessionId: SES, stage: 'planning', phase: 'end' }).ok).toBe(
        true,
      );

      const [row] = endRows(root, dir, 'planning');
      expect(row).toBeDefined();
      if (indexBefore !== null) expect(readFileSync(indexPath)).toEqual(indexBefore);
      if (headBefore !== null) {
        expect(readFileSync(join(root, '.git', 'HEAD'), 'utf8')).toBe(headBefore);
      }
      if (reason === null) {
        expect(row!.checkpoint).toBe(readCheckpoint(root, featureChangeKey(dir), 'planning'));
        expect(checkpointLog(root)).toContain('HEAD is detached');
      } else {
        expect(row!.checkpoint).toBeUndefined();
        expect(listCheckpoints(root)).toEqual([]);
        expect(checkpointLog(root)).toContain(`skipped (${reason})`);
      }
    },
  );
});

describe('large untracked files stay out of the checkpoint (RES-1, AC-24)', () => {
  it('AC-24: an untracked file over 50 MB is left out of the tree and named in the stage row', () => {
    const root = repo();
    const dir = openChange(root);
    mkdirSync(join(root, 'data'), { recursive: true });
    const big = 'data/big set [1] ünïcode.bin';
    writeFileSync(join(root, big), '');
    truncateSync(join(root, big), CHECKPOINT_MAX_UNTRACKED_BYTES + 1);
    write(root, 'data/at-limit.bin', '');
    truncateSync(join(root, 'data/at-limit.bin'), CHECKPOINT_MAX_UNTRACKED_BYTES);
    write(root, 'small.txt', 'small\n');

    recordMarkedStage(root, { sessionId: SES, stage: 'development', phase: 'start' });
    recordMarkedStage(root, { sessionId: SES, stage: 'development', phase: 'end' });

    const [row] = endRows(root, dir, 'development');
    expect(row!.checkpoint_skipped).toEqual([big]);
    const files = treeFiles(root, row!.checkpoint as string);
    expect(files).toContain('small.txt');
    expect(files).toContain('data/at-limit.bin');
    expect(files).not.toContain(big);
    expect(
      git(root, '-c', 'core.quotePath=true', 'status', '--porcelain', '--untracked-files=all'),
    ).toContain('?? "data/big set [1] \\303\\274n\\303\\257code.bin"');
    expect(checkpointLog(root)).toContain('left out 1 untracked file(s) over 50 MB');
  });
});

describe('closing a change removes its refs and only its refs (RES-7, AC-25)', () => {
  it('AC-25: closeActiveFeature deletes refs/paqad/checkpoints/<ULID>/ and leaves every other ref', () => {
    const root = repo();
    const dir = openChange(root);
    const change = featureChangeKey(dir);
    for (const stage of ['planning', 'specification']) {
      recordMarkedStage(root, { sessionId: SES, stage, phase: 'start' });
      recordMarkedStage(root, { sessionId: SES, stage, phase: 'end' });
    }
    expect(writeCheckpoint(root, { change: OTHER, stage: 'planning' }).written).toBe(true);
    git(root, 'update-ref', 'refs/paqad/notes/keep', 'HEAD');
    git(root, 'tag', 'v1');
    git(root, 'branch', 'feature-x');
    expect(listCheckpoints(root, change).map((entry) => entry.stage)).toEqual([
      'planning',
      'specification',
    ]);
    const others = () =>
      git(root, 'for-each-ref', '--format=%(refname) %(objectname)')
        .split('\n')
        .filter((line) => !line.startsWith(`refs/paqad/checkpoints/${change}/`));
    const before = others();

    closeActiveFeature(root, SES);

    expect(currentFeature(root, SES)).toBeNull();
    expect(listCheckpoints(root, change)).toEqual([]);
    expect(others()).toEqual(before);
    expect(before).toContain(
      `${checkpointRefName(OTHER, 'planning')} ${readCheckpoint(root, OTHER, 'planning')}`,
    );
  });

  it('RES-7: removal refuses every ref that is not refs/paqad/checkpoints/<ULID>/<known stage>', () => {
    const root = repo();
    const refused = [
      'refs/heads/main',
      'refs/paqad/notes/keep',
      `refs/paqad/checkpoints/${CHANGE}/not-a-stage`,
      'refs/paqad/checkpoints/not-a-ulid/planning',
      `refs/paqad/checkpoints/${CHANGE}/planning/extra`,
    ];
    for (const ref of refused.slice(1)) git(root, 'update-ref', ref, 'HEAD');
    const unsafe = [
      ...refused,
      `refs/paqad/checkpoints/${CHANGE.toLowerCase()}/planning`,
      'refs/paqad/checkpoints/../heads/main',
      `-d refs/paqad/checkpoints/${CHANGE}/planning`,
    ];
    for (const ref of unsafe) expect(removeCheckpointRef(root, ref)).toBe(false);
    for (const ref of refused) {
      expect(git(root, 'rev-parse', '-q', '--verify', ref)).not.toBe('');
    }
    expect(listCheckpoints(root)).toEqual([]);
  });

  it('RES-7: prune removes the refs of closed and deleted changes and keeps an open change’s refs', () => {
    const root = repo();
    const open = `open-change-${CHANGE}`;
    const closed = `closed-change-${OTHER}`;
    const gone = '01M8NKSK002DYKK3BMQB1FB288';
    seedFeatureRecord(root, open, {
      adapter: 'claude-code',
      sessionId: SES,
      lane: 'full',
      status: 'active',
    });
    seedFeatureRecord(root, closed, {
      adapter: 'claude-code',
      sessionId: SES,
      lane: 'fast',
      status: 'done',
    });
    for (const change of [CHANGE, OTHER, gone]) {
      expect(writeCheckpoint(root, { change, stage: 'planning' }).written).toBe(true);
    }

    const liveness = { bootId: 'boot-a', hostId: 'host-a', pidAlive: () => false };
    const result = runPrune(root, { origin: 'prune', checkpoints: GIT_CHECKPOINT_REFS, liveness });

    expect(result.counts.checkpoint_refs).toBe(1);
    expect(listCheckpoints(root).map((entry) => entry.change)).toEqual([CHANGE, gone]);

    const later = Date.now() + 91 * DAY_MS;
    const again = runPrune(root, {
      origin: 'prune',
      checkpoints: GIT_CHECKPOINT_REFS,
      liveness,
      now: () => later,
    });

    expect(again.counts.checkpoint_refs).toBe(1);
    expect(listCheckpoints(root).map((entry) => entry.change)).toEqual([CHANGE]);
  });

  it('RES-7 AC-13: prune in one git work tree keeps the refs of a change open in another and removes them once it closes there', () => {
    const main = repo();
    const sibling = join(tempDir(), 'sibling');
    git(main, 'worktree', 'add', '-q', '-b', 'sibling', sibling);
    mkdirSync(join(sibling, '.paqad'), { recursive: true });
    const elsewhere = `open-elsewhere-${OTHER}`;
    seedFeatureRecord(sibling, elsewhere, {
      adapter: 'claude-code',
      sessionId: SES,
      lane: 'full',
      status: 'active',
    });
    expect(writeCheckpoint(sibling, { change: OTHER, stage: 'planning' }).written).toBe(true);
    expect(listCheckpoints(main).map((entry) => entry.change)).toEqual([OTHER]);
    const liveness = { bootId: 'boot-a', hostId: 'host-a', pidAlive: () => false };

    const kept = runPrune(main, { origin: 'prune', checkpoints: GIT_CHECKPOINT_REFS, liveness });

    expect(kept.status).toBe('done');
    expect(kept.counts.checkpoint_refs).toBe(0);
    expect(readCheckpoint(sibling, OTHER, 'planning')).not.toBeNull();

    updateFeatureRecord(sibling, elsewhere, { status: 'done' });
    const removed = runPrune(main, { origin: 'prune', checkpoints: GIT_CHECKPOINT_REFS, liveness });

    expect(removed.counts.checkpoint_refs).toBe(1);
    expect(listCheckpoints(sibling)).toEqual([]);
  });
});
