import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { PATHS } from '@/core/constants/paths.js';
import { featureChangeKey, featureFilePath } from '@/feature-evidence/paths.js';
import {
  appendFeatureStageRow,
  openFeatureChange,
  readFeatureStageUnit,
} from '@/feature-evidence/stage-ledger.js';
import { hudUsageStopPath } from '@/hud/files.js';
import { writeWorkflowState } from '@/pipeline/workflow-state.js';
import { persistLedgerSessionId } from '@/rag-ledger/session.js';
import { checkpointRefName } from '@/stage-evidence/checkpoint.js';
import { recordMarkedStage } from '@/stage-evidence/live-writer.js';
import {
  USAGE_STOP_SCHEMA,
  continueLane,
  continueTimelineNote,
  finishedStages,
  handleUsageHook,
  inferInterruptedLane,
  interruptedStage,
  latestUsageStop,
  readUsageStopFile,
  recordUsageStop,
  shownUsageStop,
  type ContinueClaim,
  type UsageStop,
} from '@/stage-evidence/usage-stop.js';

const control = vi.hoisted(() => ({
  onGit: null as null | ((args: readonly string[]) => void),
}));

vi.mock('execa', async (importOriginal) => {
  const real = await importOriginal<typeof import('execa')>();
  const execaSync = (file: string, args: readonly string[], options: object) => {
    control.onGit?.(args);
    return real.execaSync(file, [...args], options);
  };
  return { ...real, execaSync };
});

const SES = 'ses-usage-edge';
const roots: string[] = [];
const savedEnv = { TMPDIR: process.env.TMPDIR, TEMP: process.env.TEMP, TMP: process.env.TMP };

afterEach(() => {
  control.onGit = null;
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

function project(withGit = false): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'paqad-usage-edge-')));
  roots.push(root);
  mkdirSync(join(root, '.paqad'), { recursive: true });
  writeFileSync(join(root, PATHS.FRAMEWORK_PATH), '~/.paqad-ai/current\n');
  if (withGit) {
    git(root, 'init', '-q');
    git(root, 'config', 'user.email', 't@example.com');
    git(root, 'config', 'user.name', 'Test');
    git(root, 'config', 'commit.gpgsign', 'false');
    writeFileSync(join(root, '.gitignore'), '.paqad/\n');
    writeFileSync(join(root, 'a.txt'), 'a\n');
    git(root, 'add', '-A');
    git(root, 'commit', '-q', '-m', 'first');
  }
  return root;
}

function lane(
  root: string,
  done: string[],
  running: string | null,
  sessionId = SES,
  title = 'ORD-9 usage edge',
): string {
  const dir = openFeatureChange(root, sessionId, {
    adapter: 'claude-code',
    title,
    issue: 'ORD-9',
    lane: 'full',
  });
  persistLedgerSessionId(root, sessionId);
  writeWorkflowState(root, sessionId, {
    active: { workflow: 'feature-development', lane: 'full', reason: 'a full change' },
    paused: [],
  });
  for (const stage of done) {
    recordMarkedStage(root, { sessionId, stage, phase: 'start' });
    recordMarkedStage(root, { sessionId, stage, phase: 'end' });
  }
  if (running) recordMarkedStage(root, { sessionId, stage: running, phase: 'start' });
  return dir;
}

function writeStopFile(root: string, sessionId: string, body: unknown): void {
  const path = hudUsageStopPath(root, sessionId);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, typeof body === 'string' ? body : JSON.stringify(body));
}

function stopFile(stop: Partial<UsageStop> | null, continued: Partial<ContinueClaim> | null) {
  return {
    schema: USAGE_STOP_SCHEMA,
    stop: stop && {
      error: 'rate_limit',
      stopped_at: '2026-01-01T00:00:00.000Z',
      resets_at: null,
      auto_resume: false,
      ...stop,
    },
    cleared_at: null,
    continued: continued && { source: 'command', ...continued },
    pending_context: null,
  };
}

describe('RES-4: the usage-stop file is read tolerantly (AC-34)', () => {
  it('AC-34: a file that is not an object, or holds a broken stop or claim, reads as empty parts', () => {
    const root = project();
    for (const body of ['null', '5']) {
      writeStopFile(root, SES, body);
      expect(readUsageStopFile(root, SES)).toMatchObject({ stop: null, continued: null });
    }
    writeStopFile(root, SES, {
      stop: { error: 'other', change: 'C', stage: 'review', stopped_at: '2026-01-01T00:00:00Z' },
      continued: { change: 1, stage: 'review', at: '2026-01-01T00:00:00Z' },
    });
    expect(readUsageStopFile(root, SES)).toMatchObject({ stop: null, continued: null });
    writeStopFile(root, SES, {
      stop: {
        error: 'rate_limit',
        change: 'C',
        stage: 'review',
        stopped_at: '2026-01-01T00:00:00Z',
        resets_at: 'not a time',
      },
      continued: {
        change: 'C',
        stage: 'review',
        at: '2026-01-01T00:00:00Z',
        session_id: 5,
        source: 'somewhere',
        stage_starts: 1.5,
      },
    });
    expect(readUsageStopFile(root, SES)).toMatchObject({
      stop: { resets_at: null, auto_resume: false },
      continued: { session_id: '', source: 'command', stage_starts: null },
    });
  });

  it('RES-4: the latest stop across sessions is the newest one', () => {
    const root = project();
    writeStopFile(root, 'ses-a', stopFile({ change: 'A', stage: 'review' }, null));
    writeStopFile(
      root,
      'ses-b',
      stopFile({ change: 'B', stage: 'review', stopped_at: '2026-02-01T00:00:00.000Z' }, null),
    );
    writeStopFile(root, 'ses-c', stopFile(null, null));
    expect(latestUsageStop(root)?.change).toBe('B');
  });
});

describe('RES-4: the stage reading behind a stop (AC-27, AC-28)', () => {
  it('AC-28: with two stages open the later one is the interrupted one and neither counts as finished', () => {
    const rows = [
      { kind: 'stage_start', stage: 'planning' },
      { kind: 'stage_start', stage: 'specification' },
      { kind: 'note' },
    ];
    expect(interruptedStage(rows)).toBe('specification');
    expect(finishedStages(rows, 'specification')).toEqual([]);
    const restarted = [...rows, { kind: 'stage_start', stage: 'planning' }];
    expect(interruptedStage(restarted)).toBe('planning');
  });

  it('AC-27: a stop with no clock given is stamped now', () => {
    const root = project();
    lane(root, [], 'planning');
    const before = Date.now();
    const outcome = recordUsageStop(root, SES);
    expect(outcome.recorded).toBe(true);
    if (outcome.recorded) {
      expect(Date.parse(outcome.stop.stopped_at)).toBeGreaterThanOrEqual(before - 1000);
    }
  });

  it('AC-38: the band hides a stop once its stage ended after it, and keeps one that did not', () => {
    const root = project();
    const dir = lane(root, [], 'planning');
    const change = featureChangeKey(dir);
    const stop = { change, stage: 'planning', stopped_at: '2020-01-01T00:00:00.000Z' };
    writeStopFile(root, SES, stopFile(stop, null));
    const rows = readFeatureStageUnit(root, dir) as Array<Record<string, unknown>>;
    expect(shownUsageStop(root, SES, dir, rows)).not.toBeNull();
    const ended = [...rows, { kind: 'stage_end', stage: 'planning' }];
    expect(shownUsageStop(root, SES, dir, ended)).not.toBeNull();
    const later = [...rows, { kind: 'stage_end', stage: 'planning', recorded_at: '2021-01-01' }];
    expect(shownUsageStop(root, SES, dir, later)).toBeNull();
    const before = [...rows, { kind: 'stage_end', stage: 'planning', recorded_at: '2019-01-01' }];
    expect(shownUsageStop(root, SES, dir, before)).not.toBeNull();
  });
});

describe('RES-5: the hook events a stop ignores (AC-27, AC-40)', () => {
  it('AC-40: an unknown event, an unknown notification and an auto-resume change with no stop do nothing', () => {
    const root = project();
    const event = (body: Record<string, unknown>) =>
      handleUsageHook(root, JSON.stringify({ session_id: SES, ...body }));
    expect(event({ hook_event_name: 'PreToolUse' })).toEqual({ action: 'ignored', detail: null });
    expect(event({ hook_event_name: 'Notification', notification_type: 'idle' })).toEqual({
      action: 'ignored',
      detail: null,
    });
    expect(
      event({ hook_event_name: 'Notification', notification_type: 'quota_auto_resume_stale' }),
    ).toEqual({ action: 'ignored', detail: 'quota_auto_resume_stale' });
  });
});

describe('RES-5: the timeline note of a continue (AC-29)', () => {
  const claim = (over: Partial<ContinueClaim>): ContinueClaim => ({
    change: 'C',
    stage: 'development',
    session_id: SES,
    at: '2026-01-01T00:00:00.000Z',
    source: 'command',
    base_stage: 'specification',
    missing_checkpoint: false,
    changed_files: null,
    stage_starts: 1,
    ...over,
  });

  it('AC-29: names the first stage, a missing checkpoint, an unread diff and the changed file count', () => {
    expect(continueTimelineNote(claim({ base_stage: null }))).toBe(
      'Continued after a stop from the first stage',
    );
    expect(continueTimelineNote(claim({ missing_checkpoint: true }))).toContain(
      'the specification checkpoint is missing, so no diff',
    );
    expect(continueTimelineNote(claim({}))).toBe(
      'Continued after a stop from the specification checkpoint',
    );
    expect(continueTimelineNote(claim({ changed_files: 1 }))).toContain('1 file differ');
    expect(continueTimelineNote(claim({ changed_files: 3 }))).toContain('3 files differ');
  });
});

describe('RES-5: continuing a lane at its edges (AC-28 to AC-31)', () => {
  it('AC-28: a project with no change has nothing to continue', () => {
    const root = project();
    expect(continueLane(root, { sessionId: SES, source: 'command' })).toMatchObject({
      status: 'no-change',
      dir: null,
    });
  });

  it('AC-29: a specification that is not valid JSON is named as not frozen', () => {
    const root = project();
    const dir = lane(root, ['planning'], 'specification');
    writeFileSync(join(root, featureFilePath(dir, 'specification')), 'not json');
    const outcome = continueLane(root, { sessionId: SES, source: 'command' });
    expect(outcome.status).toBe('continued');
    expect(outcome.lines.join('\n')).toContain('(not frozen)');
  });

  it('AC-30: a newer stop than every claim lets the continue run, and only that stage’s stops are cleared', () => {
    const root = project();
    const dir = lane(root, [], 'planning');
    const change = featureChangeKey(dir);
    const claim = { change, stage: 'planning', session_id: '' };
    writeStopFile(root, 'ses-a', stopFile(null, { ...claim, at: '2020-01-01T00:00:00.000Z' }));
    writeStopFile(root, 'ses-b', stopFile(null, { ...claim, at: '2020-01-02T00:00:00.000Z' }));
    writeStopFile(root, 'ses-c', stopFile({ change, stage: 'planning' }, null));
    writeStopFile(root, 'ses-bb', stopFile(null, { ...claim, at: '2019-06-01T00:00:00.000Z' }));
    writeStopFile(
      root,
      'ses-d',
      stopFile({ change, stage: 'planning', stopped_at: '2019-01-01T00:00:00.000Z' }, null),
    );
    writeStopFile(root, 'ses-e', stopFile({ change: 'OTHER', stage: 'planning' }, null));
    writeStopFile(root, 'ses-f', stopFile(null, { ...claim, stage: 'review', at: '2020-01-01' }));

    expect(continueLane(root, { sessionId: SES, source: 'command' }).status).toBe('continued');
    expect(readUsageStopFile(root, 'ses-c').stop).toBeNull();
    expect(readUsageStopFile(root, 'ses-e').stop?.change).toBe('OTHER');
  });

  it('AC-30: a claim by a gone session before the stage restarted lets the continue run; an anonymous one does not', () => {
    const root = project();
    const dir = lane(root, [], 'planning');
    const change = featureChangeKey(dir);
    const at = '2020-01-01T00:00:00.000Z';
    writeStopFile(root, 'ses-a', stopFile(null, { change, stage: 'planning', at, session_id: '' }));
    expect(continueLane(root, { sessionId: SES, source: 'command' }).status).toBe(
      'already-resumed',
    );
    writeStopFile(
      root,
      'ses-a',
      stopFile(null, { change, stage: 'planning', at, session_id: 'ses-gone' }),
    );
    rmSync(hudUsageStopPath(root, SES), { force: true });
    expect(continueLane(root, { sessionId: SES, source: 'command' }).status).toBe('continued');
  });

  it('AC-28: an interrupted stage paqad does not know continues from the last finished stage', () => {
    const root = project();
    const dir = lane(root, ['planning'], null);
    appendFeatureStageRow(root, SES, dir, { kind: 'stage_start', stage: 'mystery' });
    const outcome = continueLane(root, { sessionId: SES, source: 'command' });
    expect(outcome).toMatchObject({ status: 'continued', stage: 'mystery' });
    expect(outcome.previous?.stage).toBe('planning');
  });
});

describe('RES-5: continuing with git checkpoints (AC-31, AC-32)', () => {
  it('AC-32: a diff of more than 20 files lists 20 and counts the rest', () => {
    const root = project(true);
    lane(root, ['planning'], 'specification');
    for (let index = 0; index < 25; index += 1) {
      writeFileSync(join(root, `new-${String(index).padStart(2, '0')}.txt`), `${index}\n`);
    }
    const outcome = continueLane(root, { sessionId: SES, source: 'command' });
    expect(outcome.diff).toHaveLength(25);
    expect(outcome.lines.filter((line) => line.startsWith('  A '))).toHaveLength(20);
    expect(outcome.lines).toContain('  and 5 more');
  });

  it('AC-31: a diff paqad cannot read restarts the stage on the current tree and says so', () => {
    const root = project(true);
    lane(root, ['planning'], 'specification');
    const missing = join(root, 'no-such-temp');
    process.env.TMPDIR = missing;
    process.env.TEMP = missing;
    process.env.TMP = missing;
    const outcome = continueLane(root, { sessionId: SES, source: 'command' });
    expect(outcome.status).toBe('continued');
    expect(outcome.diff).toBeNull();
    expect(outcome.lines.join('\n')).toContain('paqad could not read the diff from the planning');
  });

  it('AC-30: a continue claimed by another session while this one reads the diff starts no second run', () => {
    const root = project(true);
    const dir = lane(root, ['planning'], 'specification');
    const change = featureChangeKey(dir);
    control.onGit = (args) => {
      if (!args.includes('diff-tree')) return;
      writeStopFile(
        root,
        'ses-racer',
        stopFile(null, {
          change,
          stage: 'specification',
          session_id: '',
          at: new Date().toISOString(),
        }),
      );
    };
    const outcome = continueLane(root, { sessionId: SES, source: 'command' });
    expect(outcome.status).toBe('already-resumed');
    expect(readUsageStopFile(root, SES).continued).toBeNull();
  });

  it('FR-50: the newest open change with a running stage is offered, from its last checkpoint that still matches', () => {
    const root = project(true);
    const older = lane(root, ['planning', 'specification'], 'development', 'ses-old', 'ORD-1 old');
    lane(root, [], null, 'ses-new', 'ORD-2 new');
    const change = featureChangeKey(older);
    git(root, 'update-ref', checkpointRefName(change, 'specification'), 'HEAD');
    const found = inferInterruptedLane(root, Date.now() + 60 * 60 * 1000);
    expect(found).toMatchObject({ dir: older, stage: 'development', session_id: 'ses-old' });
    expect(found?.checkpoint?.stage).toBe('planning');
  });
});
