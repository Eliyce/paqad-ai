import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { PATHS } from '@/core/constants/paths.js';
import { featureChangeKey, featureFilePath } from '@/feature-evidence/paths.js';
import {
  closeActiveFeature,
  openFeatureChange,
  readFeatureStageUnit,
} from '@/feature-evidence/stage-ledger.js';
import { hudHeartbeatPath, hudUsageStopPath } from '@/hud/files.js';
import { buildHudSnapshot } from '@/hud/snapshot.js';
import { writeWorkflowState } from '@/pipeline/workflow-state.js';
import { persistLedgerSessionId } from '@/rag-ledger/session.js';
import {
  checkpointRefName,
  readCheckpoint,
  removeCheckpointRef,
} from '@/stage-evidence/checkpoint.js';
import { recordMarkedStage } from '@/stage-evidence/live-writer.js';
import {
  continueLane,
  handleUsageHook,
  inferInterruptedLane,
  readUsageStopFile,
  usageStopSessionStartText,
} from '@/stage-evidence/usage-stop.js';

const SES = 'ses-usage-continue';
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

function write(root: string, rel: string, body: string): void {
  writeFileSync(join(root, rel), body);
}

function repo(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'paqad-usage-continue-')));
  roots.push(root);
  git(root, 'init', '-q');
  git(root, 'config', 'user.email', 't@example.com');
  git(root, 'config', 'user.name', 'Test');
  git(root, 'config', 'commit.gpgsign', 'false');
  git(root, 'checkout', '-q', '-b', 'main');
  mkdirSync(join(root, '.paqad'), { recursive: true });
  writeFileSync(join(root, PATHS.FRAMEWORK_PATH), '~/.paqad-ai/current\n');
  write(root, '.gitignore', '.paqad/\n');
  write(root, 'a.txt', 'a1\n');
  write(root, 'b.txt', 'b1\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'first');
  return root;
}

function openChange(root: string): string {
  const dir = openFeatureChange(root, SES, {
    adapter: 'claude-code',
    title: 'ORD-7 continue after a stop',
    issue: 'ORD-7',
    lane: 'full',
  });
  persistLedgerSessionId(root, SES);
  writeWorkflowState(root, SES, {
    active: { workflow: 'feature-development', lane: 'full', reason: 'a full change' },
    paused: [],
  });
  writeFileSync(
    join(root, featureFilePath(dir, 'specification')),
    JSON.stringify({ frozen: true, acceptance_criteria: [] }),
  );
  writeFileSync(join(root, featureFilePath(dir, 'plan')), JSON.stringify({ steps: [] }));
  return dir;
}

function stage(root: string, name: string, phase: 'start' | 'end'): void {
  expect(recordMarkedStage(root, { sessionId: SES, stage: name, phase }).ok).toBe(true);
}

function endRows(root: string, dir: string, name: string): number {
  return readFeatureStageUnit(root, dir).filter(
    (row) => row.kind === 'stage_end' && row.stage === name,
  ).length;
}

function stopNow(root: string, at = new Date()): void {
  const raw = JSON.stringify({
    session_id: SES,
    hook_event_name: 'StopFailure',
    error: 'rate_limit',
  });
  expect(handleUsageHook(root, raw, at).action).toBe('recorded');
}

function treeOf(root: string, dir: string, name: string): string {
  const commit = readCheckpoint(root, featureChangeKey(dir), name);
  expect(commit).not.toBeNull();
  return git(root, 'rev-parse', `${commit}^{tree}`);
}

function planningAndSpec(root: string): void {
  stage(root, 'planning', 'start');
  write(root, 'plan-notes.txt', 'plan\n');
  stage(root, 'planning', 'end');
  stage(root, 'specification', 'start');
  write(root, 'a.txt', 'a2\n');
  stage(root, 'specification', 'end');
}

function development(root: string, part: 'first' | 'rest' | 'all'): void {
  if (part !== 'rest') write(root, 'b.txt', 'b2\n');
  if (part !== 'first') write(root, 'c.txt', 'c-new\n');
}

describe('AC-28 AC-29 AC-32: a lane stopped mid-stage continues from the last finished stage', () => {
  it('AC-28: finished stages are not re-run, the stage restarts with the diff, and the final tree equals an uninterrupted run', () => {
    const plain = repo();
    const plainDir = openChange(plain);
    planningAndSpec(plain);
    stage(plain, 'development', 'start');
    development(plain, 'all');
    stage(plain, 'development', 'end');

    const root = repo();
    const dir = openChange(root);
    planningAndSpec(root);
    stage(root, 'development', 'start');
    development(root, 'first');
    stopNow(root);
    const indexBefore = readFileSync(join(root, '.git', 'index'));

    const outcome = continueLane(root, { sessionId: SES, source: 'command' });

    expect(outcome.status).toBe('continued');
    expect(outcome.stage).toBe('development');
    expect(outcome.finished).toEqual(['planning', 'specification']);
    expect(outcome.previous).toMatchObject({
      stage: 'specification',
      missing: false,
      checkpoint: readCheckpoint(root, featureChangeKey(dir), 'specification'),
    });
    expect(outcome.diff).toEqual([{ status: 'M', path: 'b.txt' }]);
    expect(readFileSync(join(root, 'b.txt'), 'utf8')).toBe('b2\n');
    expect(readFileSync(join(root, '.git', 'index'))).toEqual(indexBefore);
    expect(readUsageStopFile(root, SES).stop).toBeNull();

    stage(root, 'development', 'start');
    development(root, 'rest');
    stage(root, 'development', 'end');

    expect(endRows(root, dir, 'planning')).toBe(1);
    expect(endRows(root, dir, 'specification')).toBe(1);
    expect(endRows(root, dir, 'development')).toBe(1);
    expect(treeOf(root, dir, 'development')).toBe(treeOf(plain, plainDir, 'development'));
  });

  it('AC-29: the continue re-reads the frozen spec and plan and names the one stage to run again', () => {
    const root = repo();
    const dir = openChange(root);
    planningAndSpec(root);
    stage(root, 'development', 'start');
    stopNow(root);

    const outcome = continueLane(root, { sessionId: SES, source: 'prompt' });

    const specText = readFileSync(join(root, featureFilePath(dir, 'specification')), 'utf8');
    expect(outcome.spec).toEqual({
      path: featureFilePath(dir, 'specification'),
      present: true,
      frozen: true,
      sha256: createHash('sha256').update(specText).digest('hex'),
    });
    expect(outcome.plan?.present).toBe(true);
    expect(outcome.context).toContain('Run the development stage again');
    expect(outcome.context).toContain(featureFilePath(dir, 'plan'));
    expect(outcome.context).toContain('do not run a finished stage again');
  });

  it('AC-32: edits made after the stop are kept and the band reports the difference from the checkpoint', () => {
    const root = repo();
    const dir = openChange(root);
    planningAndSpec(root);
    stage(root, 'development', 'start');
    stopNow(root);
    write(root, 'mine.txt', 'my edit while paused\n');
    write(root, 'b.txt', 'b-mine\n');

    const outcome = continueLane(root, { sessionId: SES, source: 'command' });

    expect(outcome.diff).toEqual([
      { status: 'M', path: 'b.txt' },
      { status: 'A', path: 'mine.txt' },
    ]);
    expect(readFileSync(join(root, 'mine.txt'), 'utf8')).toBe('my edit while paused\n');
    expect(readFileSync(join(root, 'b.txt'), 'utf8')).toBe('b-mine\n');
    const snapshot = buildHudSnapshot(root, SES);
    const entry = snapshot.timeline.find((row) => row.kind === 'continue');
    expect(entry?.note).toBe(
      'Continued after a stop · 2 files differ from the specification checkpoint',
    );
    expect(snapshot.usage_stop).toBeUndefined();
    expect(dir).toBeTruthy();
  });
});

describe('AC-28 AC-30 AC-31: the edge cases of a continue', () => {
  it('AC-28: a stop in the first stage restarts it with no previous checkpoint', () => {
    const root = repo();
    openChange(root);
    stage(root, 'planning', 'start');
    stopNow(root);

    const outcome = continueLane(root, { sessionId: SES, source: 'command' });

    expect(outcome.status).toBe('continued');
    expect(outcome.stage).toBe('planning');
    expect(outcome.finished).toEqual([]);
    expect(outcome.previous).toBeNull();
    expect(outcome.diff).toBeNull();
    expect(outcome.lines.join('\n')).toContain('planning is the first stage');
  });

  it('AC-31: a pruned or removed checkpoint is named, the stage restarts on the current tree with no diff, and no file is restored', () => {
    const root = repo();
    const dir = openChange(root);
    planningAndSpec(root);
    stage(root, 'development', 'start');
    write(root, 'b.txt', 'b-in-flight\n');
    stopNow(root);
    const ref = checkpointRefName(featureChangeKey(dir), 'specification');
    expect(removeCheckpointRef(root, ref)).toBe(true);
    const status = git(root, 'status', '--porcelain');

    const outcome = continueLane(root, { sessionId: SES, source: 'command' });

    expect(outcome.status).toBe('continued');
    expect(outcome.previous).toEqual({
      stage: 'specification',
      ref,
      checkpoint: null,
      missing: true,
    });
    expect(outcome.diff).toBeNull();
    expect(outcome.lines.join('\n')).toContain(`checkpoint ${ref} is missing`);
    expect(outcome.finished).toEqual(['planning', 'specification']);
    expect(readFileSync(join(root, 'b.txt'), 'utf8')).toBe('b-in-flight\n');
    expect(git(root, 'status', '--porcelain')).toBe(status);
  });

  it('AC-30: two continues start one run; the second says the stage is already resumed', () => {
    const root = repo();
    openChange(root);
    stage(root, 'planning', 'start');
    stopNow(root);

    const outcomes = [
      continueLane(root, { sessionId: SES, source: 'command' }),
      continueLane(root, { sessionId: SES, source: 'command' }),
    ];

    expect(outcomes.map((outcome) => outcome.status)).toEqual(['continued', 'already-resumed']);
    expect(outcomes[1]!.lines[0]).toContain('already resumed');
  });

  it('AC-30: two continues under different session ids start one run and clear the stop everywhere', () => {
    const root = repo();
    const dir = openChange(root);
    stage(root, 'planning', 'start');
    stopNow(root);

    const first = continueLane(root, {
      sessionId: 'ses-terminal',
      source: 'command',
      feature: dir,
    });
    const second = continueLane(root, { sessionId: 'ses-host', source: 'command', feature: dir });
    const third = continueLane(root, { sessionId: SES, source: 'prompt' });

    expect([first.status, second.status, third.status]).toEqual([
      'continued',
      'already-resumed',
      'already-resumed',
    ]);
    expect(readUsageStopFile(root, SES).stop).toBeNull();
    expect(readUsageStopFile(root, 'ses-host').continued).toBeNull();
  });

  it('AC-30: the host auto-resume and the command race; one run starts', () => {
    const root = repo();
    openChange(root);
    stage(root, 'planning', 'start');
    stopNow(root);
    const fired = JSON.stringify({
      session_id: SES,
      hook_event_name: 'Notification',
      notification_type: 'quota_auto_resume_fired',
    });

    expect(handleUsageHook(root, fired).action).toBe('continued');
    expect(continueLane(root, { sessionId: SES, source: 'command' }).status).toBe(
      'already-resumed',
    );
    expect(handleUsageHook(root, fired)).toEqual({
      action: 'not-continued',
      detail: 'already-resumed',
    });
  });

  it('AC-28: an already closed change has nothing to continue', () => {
    const root = repo();
    openChange(root);
    stage(root, 'planning', 'start');
    stopNow(root);
    closeActiveFeature(root, SES);

    expect(continueLane(root, { sessionId: SES, source: 'command' }).status).toBe('closed');
  });

  it('RES-5: a continue before the reported reset time warns and proceeds', () => {
    const root = repo();
    openChange(root);
    stage(root, 'planning', 'start');
    stopNow(root);
    const path = hudUsageStopPath(root, SES);
    const file = JSON.parse(readFileSync(path, 'utf8'));
    const resetsAt = new Date(Date.now() + 3_600_000).toISOString();
    writeFileSync(path, JSON.stringify({ ...file, stop: { ...file.stop, resets_at: resetsAt } }));

    const outcome = continueLane(root, { sessionId: SES, source: 'command' });

    expect(outcome.status).toBe('continued');
    expect(outcome.early).toBe(true);
    expect(outcome.lines.join('\n')).toContain('continuing now may stop again');
  });

  it('RES-5: with no interrupted stage there is nothing to continue', () => {
    const root = repo();
    openChange(root);
    stage(root, 'planning', 'start');
    stage(root, 'planning', 'end');

    expect(continueLane(root, { sessionId: SES, source: 'command' }).status).toBe(
      'nothing-to-continue',
    );
  });
});

describe('FR-50: a host with no stop hook spots an interrupted lane at the next session start', () => {
  function beat(root: string, session: string, at: Date): void {
    const path = hudHeartbeatPath(root, session);
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(
      path,
      `${JSON.stringify({ schema: 'paqad.heartbeat/1', session_id: session, written_at: at.toISOString() })}\n`,
    );
  }

  it('FR-50: a gone heartbeat plus the last checkpoint offers the same one-step continue', () => {
    const root = repo();
    const dir = openChange(root);
    planningAndSpec(root);
    stage(root, 'development', 'start');
    development(root, 'first');
    const now = new Date();
    beat(root, SES, now);
    expect(usageStopSessionStartText(root, now)).toBeNull();

    const later = new Date(now.getTime() + 10 * 60_000);
    const lane = inferInterruptedLane(root, later.getTime());
    const spec = readCheckpoint(root, featureChangeKey(dir), 'specification')!;
    expect(lane).toEqual({
      dir,
      change: featureChangeKey(dir),
      stage: 'development',
      session_id: SES,
      checkpoint: { stage: 'specification', commit: spec },
    });
    const text = usageStopSessionStartText(root, later)!;
    expect(text).toBe(
      `[paqad] ${dir} stopped at development and its session is gone; the last checkpoint is specification (${spec.slice(0, 12)}). Say "continue paqad", or run \`paqad-ai resume --continue --feature ${dir}\`.`,
    );

    const outcome = continueLane(root, {
      sessionId: 'ses-next-host-session',
      source: 'prompt',
      now: () => later,
    });
    expect(outcome.status).toBe('continued');
    expect(outcome.dir).toBe(dir);
    expect(outcome.stage).toBe('development');
    expect(outcome.previous).toMatchObject({ stage: 'specification', missing: false });
    expect(outcome.diff?.map((entry) => entry.path)).toEqual(['b.txt']);
    expect(
      continueLane(root, { sessionId: 'ses-next-host-session', source: 'prompt', now: () => later })
        .status,
    ).toBe('already-resumed');
  });

  it('FR-50: the first stage with no checkpoint yet, a recorded stop and a closed change', () => {
    const root = repo();
    const dir = openChange(root);
    stage(root, 'planning', 'start');
    expect(usageStopSessionStartText(root)).toBe(
      `[paqad] ${dir} stopped at planning and its session is gone; there is no checkpoint yet, so the stage restarts on the working tree as it is. Say "continue paqad", or run \`paqad-ai resume --continue --feature ${dir}\`.`,
    );
    stopNow(root);
    expect(usageStopSessionStartText(root)).toMatch(/^\[paqad\] Paused by usage limit at planning/);
    const other = repo();
    openChange(other);
    stage(other, 'planning', 'start');
    closeActiveFeature(other, SES);
    expect(inferInterruptedLane(other)).toBeNull();
  });
});
