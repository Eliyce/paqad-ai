import {
  appendFileSync,
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';

import { execaSync } from 'execa';
import { dirname, join } from 'pathe';

import { PATHS } from '@/core/constants/paths.js';
import type { SessionLedgerRow } from '@/session-ledger/ledger.js';

import { isKnownStage } from './stages.js';

export const CHECKPOINT_REF_ROOT = 'refs/paqad/checkpoints';
export const CHECKPOINT_MAX_UNTRACKED_BYTES = 50 * 1024 * 1024;
export const CHECKPOINT_BUDGET_MS = 500;
export const CHECKPOINT_DEADLINE_MS = 5_000;

const CHANGE_ULID_RE = /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/;
const COMMIT_RE = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const IN_PROGRESS_MARKERS = [
  'MERGE_HEAD',
  'rebase-merge',
  'rebase-apply',
  'CHERRY_PICK_HEAD',
  'REVERT_HEAD',
] as const;
const IDENTITY_ENV = {
  GIT_AUTHOR_NAME: 'paqad',
  GIT_AUTHOR_EMAIL: 'paqad@localhost',
  GIT_COMMITTER_NAME: 'paqad',
  GIT_COMMITTER_EMAIL: 'paqad@localhost',
};

export type CheckpointSkipReason =
  | 'invalid-ref'
  | 'not-a-git-repo'
  | 'no-commits'
  | 'operation-in-progress'
  | 'index-locked'
  | 'overran'
  | 'git-failed';

export interface CheckpointRequest {
  change: string;
  stage: string;
  clock?: () => number;
  deadlineMs?: number;
}

export type CheckpointResult =
  | {
      written: true;
      ref: string;
      commit: string;
      skipped: string[];
      detached: boolean;
      elapsed_ms: number;
    }
  | {
      written: false;
      reason: CheckpointSkipReason;
      detail: string;
      elapsed_ms: number;
    };

export interface StageCheckpointRef {
  ref: string;
  change: string;
  stage: string;
  commit: string;
}

interface GitCall {
  ok: boolean;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

interface GitOptions {
  timeout: number;
  env?: Record<string, string>;
  input?: string;
}

function runGit(cwd: string, args: readonly string[], options: GitOptions): GitCall {
  try {
    const result = execaSync('git', ['-c', 'gc.auto=0', ...args], {
      cwd,
      reject: false,
      timeout: Math.max(1, options.timeout),
      windowsHide: true,
      stripFinalNewline: false,
      env: { GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', ...options.env },
      ...(options.input === undefined ? { stdin: 'ignore' as const } : { input: options.input }),
    });
    return {
      ok: result.exitCode === 0 && result.timedOut !== true,
      stdout: typeof result.stdout === 'string' ? result.stdout : '',
      stderr: typeof result.stderr === 'string' ? result.stderr : '',
      timedOut: result.timedOut === true,
    };
  } catch (error) {
    return {
      ok: false,
      stdout: '',
      stderr: error instanceof Error ? error.message : String(error),
      timedOut: false,
    };
  }
}

export function checkpointRefName(change: string, stage: string): string {
  return `${CHECKPOINT_REF_ROOT}/${change}/${stage}`;
}

export function isValidChangeUlid(change: string): boolean {
  return CHANGE_ULID_RE.test(change);
}

export function parseCheckpointRef(ref: string): { change: string; stage: string } | null {
  const parts = ref.split('/');
  if (parts.length !== 5 || `${parts[0]}/${parts[1]}/${parts[2]}` !== CHECKPOINT_REF_ROOT) {
    return null;
  }
  const change = parts[3]!;
  const stage = parts[4]!;
  return isValidChangeUlid(change) && isKnownStage(stage) ? { change, stage } : null;
}

export function appendCheckpointLog(projectRoot: string, line: string, now = new Date()): void {
  try {
    if (!existsSync(join(projectRoot, PATHS.AGENCY_DIR))) return;
    const path = join(projectRoot, PATHS.CHECKPOINT_LOG);
    mkdirSync(dirname(path), { recursive: true });
    appendFileSync(path, `${now.toISOString()} ${line}\n`);
  } catch {}
}

function nulList(text: string): string[] {
  return text.split('\0').filter((part) => part !== '');
}

function oversizedUntracked(toplevel: string, listed: string): string[] {
  const skipped: string[] = [];
  for (const path of nulList(listed)) {
    try {
      const stat = lstatSync(join(toplevel, path));
      if (stat.isFile() && stat.size > CHECKPOINT_MAX_UNTRACKED_BYTES) skipped.push(path);
    } catch {}
  }
  return skipped.sort();
}

function addPathspecs(skipped: readonly string[]): string {
  return ['.', ...skipped.map((path) => `:(top,exclude,literal)${path}`)]
    .map((spec) => `${spec}\0`)
    .join('');
}

function isDetached(gitDir: string): boolean {
  try {
    return !readFileSync(join(gitDir, 'HEAD'), 'utf8').startsWith('ref:');
  } catch {
    return false;
  }
}

function blockingState(gitDir: string): { reason: CheckpointSkipReason; detail: string } | null {
  for (const marker of IN_PROGRESS_MARKERS) {
    if (existsSync(join(gitDir, marker))) {
      return { reason: 'operation-in-progress', detail: `${marker} is present` };
    }
  }
  if (existsSync(join(gitDir, 'index.lock'))) {
    return { reason: 'index-locked', detail: 'index.lock is held by another git process' };
  }
  return null;
}

function firstLine(text: string): string {
  return text.trim().split('\n')[0] ?? '';
}

interface CheckpointPlan {
  toplevel: string;
  gitDir: string;
  head: string;
  headTime: string;
  detached: boolean;
}

function planCheckpoint(
  projectRoot: string,
  remaining: () => number,
): CheckpointPlan | { reason: CheckpointSkipReason; detail: string } {
  const probe = runGit(
    projectRoot,
    ['rev-parse', '--is-inside-work-tree', '--show-toplevel', '--absolute-git-dir'],
    { timeout: remaining() },
  );
  const [inside, toplevel, gitDir] = probe.stdout.trim().split('\n');
  if (!probe.ok || inside !== 'true' || !toplevel || !gitDir) {
    return { reason: 'not-a-git-repo', detail: 'the project is not inside a git work tree' };
  }
  const head = runGit(toplevel, ['log', '-1', '--format=%H %ct', 'HEAD', '--'], {
    timeout: remaining(),
  });
  const [sha, seconds] = head.stdout.trim().split(' ');
  if (!head.ok || !sha || !COMMIT_RE.test(sha) || !/^\d+$/.test(seconds ?? '')) {
    return { reason: 'no-commits', detail: 'the repository has no commit yet' };
  }
  const blocked = blockingState(gitDir);
  if (blocked) return blocked;
  return { toplevel, gitDir, head: sha, headTime: seconds!, detached: isDetached(gitDir) };
}

function treeCommit(
  plan: CheckpointPlan,
  request: CheckpointRequest,
  remaining: () => number,
): { commit: string; skipped: string[] } | { reason: CheckpointSkipReason; detail: string } {
  const scratch = mkdtempSync(join(tmpdir(), 'paqad-checkpoint-'));
  try {
    chmodSync(scratch, 0o700);
    const index = join(scratch, 'index');
    const realIndex = join(plan.gitDir, 'index');
    if (existsSync(realIndex)) {
      copyFileSync(realIndex, index);
      chmodSync(index, 0o600);
    }
    const step = (
      args: readonly string[],
      input?: string,
      env: Record<string, string> = { GIT_INDEX_FILE: index },
    ): GitCall | null => {
      const left = remaining();
      if (left <= 0) return null;
      return runGit(plan.toplevel, args, { timeout: left, env, input });
    };
    const fail = (
      call: GitCall | null,
      what: string,
    ): { reason: CheckpointSkipReason; detail: string } =>
      call === null || call.timedOut
        ? { reason: 'overran', detail: `${what} passed the ${CHECKPOINT_DEADLINE_MS} ms limit` }
        : { reason: 'git-failed', detail: `${what}: ${firstLine(call.stderr) || 'failed'}` };

    const listed = step(['ls-files', '-z', '--others', '--exclude-standard']);
    if (!listed?.ok) return fail(listed, 'git ls-files');
    const skipped = oversizedUntracked(plan.toplevel, listed.stdout);
    const added =
      skipped.length === 0
        ? step(['add', '-A'])
        : step(
            ['add', '-A', '--pathspec-from-file=-', '--pathspec-file-nul'],
            addPathspecs(skipped),
          );
    if (!added?.ok) return fail(added, 'git add');
    const tree = step(['write-tree']);
    if (!tree?.ok) return fail(tree, 'git write-tree');
    const message = `paqad checkpoint ${request.change} ${request.stage}`;
    const date = `@${plan.headTime} +0000`;
    const made = step(
      ['commit-tree', tree.stdout.trim(), '-p', plan.head, '-m', message],
      undefined,
      { ...IDENTITY_ENV, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
    );
    if (!made?.ok || !COMMIT_RE.test(made.stdout.trim())) return fail(made, 'git commit-tree');
    return { commit: made.stdout.trim(), skipped };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

export function writeCheckpoint(projectRoot: string, request: CheckpointRequest): CheckpointResult {
  const clock = request.clock ?? Date.now;
  const started = clock();
  const deadline = started + (request.deadlineMs ?? CHECKPOINT_DEADLINE_MS);
  const remaining = () => deadline - clock();
  const skip = (reason: CheckpointSkipReason, detail: string): CheckpointResult => {
    const elapsed = clock() - started;
    appendCheckpointLog(
      projectRoot,
      `checkpoint ${request.change}/${request.stage}: skipped (${reason}) ${detail}; the stage end goes on`,
    );
    return { written: false, reason, detail, elapsed_ms: elapsed };
  };
  if (!isValidChangeUlid(request.change) || !isKnownStage(request.stage)) {
    return skip('invalid-ref', 'the change id or stage cannot name a checkpoint ref');
  }
  try {
    const plan = planCheckpoint(projectRoot, remaining);
    if ('reason' in plan) return skip(plan.reason, plan.detail);
    const made = treeCommit(plan, request, remaining);
    if ('reason' in made) return skip(made.reason, made.detail);
    const ref = checkpointRefName(request.change, request.stage);
    if (remaining() <= 0) {
      return skip('overran', `the checkpoint passed the ${CHECKPOINT_DEADLINE_MS} ms limit`);
    }
    const updated = runGit(plan.toplevel, ['update-ref', ref, made.commit], {
      timeout: remaining(),
    });
    if (!updated.ok) {
      return skip(
        updated.timedOut ? 'overran' : 'git-failed',
        `git update-ref: ${firstLine(updated.stderr) || 'failed'}`,
      );
    }
    const elapsed = clock() - started;
    const notes: string[] = [];
    if (plan.detached) notes.push('HEAD is detached');
    if (made.skipped.length > 0) {
      notes.push(
        `left out ${made.skipped.length} untracked file(s) over 50 MB: ${made.skipped.join(', ')}`,
      );
    }
    if (elapsed > CHECKPOINT_BUDGET_MS) {
      notes.push(`took ${elapsed} ms, over the ${CHECKPOINT_BUDGET_MS} ms budget`);
    }
    if (notes.length > 0) {
      appendCheckpointLog(
        projectRoot,
        `checkpoint ${request.change}/${request.stage}: written ${made.commit}; ${notes.join('; ')}`,
      );
    }
    return {
      written: true,
      ref,
      commit: made.commit,
      skipped: made.skipped,
      detached: plan.detached,
      elapsed_ms: elapsed,
    };
  } catch (error) {
    return skip('git-failed', error instanceof Error ? error.message : String(error));
  }
}

function gitToplevel(projectRoot: string): string | null {
  const probe = runGit(projectRoot, ['rev-parse', '--show-toplevel'], {
    timeout: CHECKPOINT_DEADLINE_MS,
  });
  const toplevel = probe.stdout.trim();
  return probe.ok && toplevel !== '' ? toplevel : null;
}

export function listCheckpoints(projectRoot: string, change?: string): StageCheckpointRef[] {
  if (change !== undefined && !isValidChangeUlid(change)) return [];
  const toplevel = gitToplevel(projectRoot);
  if (toplevel === null) return [];
  const prefix = change === undefined ? CHECKPOINT_REF_ROOT : `${CHECKPOINT_REF_ROOT}/${change}`;
  const listed = runGit(
    toplevel,
    ['for-each-ref', '--format=%(refname)%00%(objectname)', `${prefix}/`],
    { timeout: CHECKPOINT_DEADLINE_MS },
  );
  if (!listed.ok) return [];
  const refs: StageCheckpointRef[] = [];
  for (const line of listed.stdout.split('\n')) {
    const [ref, commit] = line.split('\0');
    if (!ref || !commit) continue;
    const parsed = parseCheckpointRef(ref);
    if (parsed) refs.push({ ref, ...parsed, commit });
  }
  return refs.sort((a, b) => (a.ref < b.ref ? -1 : a.ref > b.ref ? 1 : 0));
}

export function readCheckpoint(projectRoot: string, change: string, stage: string): string | null {
  if (!isValidChangeUlid(change) || !isKnownStage(stage)) return null;
  const toplevel = gitToplevel(projectRoot);
  if (toplevel === null) return null;
  const read = runGit(
    toplevel,
    ['rev-parse', '--verify', '-q', `${checkpointRefName(change, stage)}^{commit}`],
    { timeout: CHECKPOINT_DEADLINE_MS },
  );
  const commit = read.stdout.trim();
  return read.ok && COMMIT_RE.test(commit) ? commit : null;
}

export function removeCheckpointRef(projectRoot: string, ref: string): boolean {
  if (parseCheckpointRef(ref) === null) return false;
  const toplevel = gitToplevel(projectRoot);
  if (toplevel === null) return false;
  return runGit(toplevel, ['update-ref', '-d', ref], { timeout: CHECKPOINT_DEADLINE_MS }).ok;
}

export function removeChangeCheckpoints(projectRoot: string, change: string): string[] {
  try {
    return listCheckpoints(projectRoot, change)
      .filter((entry) => removeCheckpointRef(projectRoot, entry.ref))
      .map((entry) => entry.ref);
  } catch {
    return [];
  }
}

export const GIT_CHECKPOINT_REFS = {
  list: (projectRoot: string): StageCheckpointRef[] => listCheckpoints(projectRoot),
  remove: (projectRoot: string, ref: string): boolean => removeCheckpointRef(projectRoot, ref),
};

export function countingCheckpointRow(
  rows: readonly SessionLedgerRow[],
  stage: string,
  refCommit: string | null,
): SessionLedgerRow | null {
  if (refCommit === null) return null;
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows[index]!;
    if (row.kind === 'stage_end' && row.stage === stage && row.checkpoint === refCommit) return row;
  }
  return null;
}
