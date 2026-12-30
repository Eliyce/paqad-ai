import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { createStatusCommand, renderHudText } from '@/cli/commands/status.js';
import { PATHS } from '@/core/constants/paths.js';
import { featureChangeKey } from '@/feature-evidence/paths.js';
import {
  appendFeatureStageRow,
  closeActiveFeature,
  openFeatureChange,
  resumeFeatureByRef,
} from '@/feature-evidence/stage-ledger.js';
import { hudUsageStopPath } from '@/hud/files.js';
import { buildHudSnapshot } from '@/hud/snapshot.js';
import { writeWorkflowState } from '@/pipeline/workflow-state.js';
import { persistLedgerSessionId } from '@/rag-ledger/session.js';
import { recordMarkedStage } from '@/stage-evidence/live-writer.js';
import { STAGE_AGENT_SESSION_RELEASE } from '@/stage-evidence/stage-agent-holds.js';
import { RECORD_REPAIR_KIND, STAGE_AGENT_KIND } from '@/stage-evidence/types.js';
import {
  USAGE_STOP_SCHEMA,
  continueLane,
  handleUsageHook,
  promptContinueContext,
  readUsageStopFile,
  usageStopSessionStartText,
} from '@/stage-evidence/usage-stop.js';

import { removeTempProject } from '../runtime/temp-project.js';

const seam = vi.hoisted(() => ({ whileWaiting: null as ((lockDir: string) => void) | null }));

vi.mock('@/core/fs/file-lock.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/core/fs/file-lock.js')>();
  return {
    ...real,
    withFileLockSync: ((lockDir, fn, options) => {
      seam.whileWaiting?.(lockDir);
      return real.withFileLockSync(lockDir, fn, options);
    }) as typeof real.withFileLockSync,
  };
});

const A = 'ses-a';
const B = 'ses-b';
const T = 'ses-terminal';
const MARKER = 'marker-words-4417';
const LIMIT_SHOWN =
  'Paused by usage limit at planning · reset time not reported · say "continue paqad"';
const INTERRUPT_SHOWN = 'Interrupted at planning · say "continue paqad"';
const NOTICES = [
  'quota_auto_resume_fired',
  'quota_auto_resume_stale',
  'quota_auto_resume_disabled',
];
const roots: string[] = [];
const epoch = Date.now() + 3_600_000;
const t = (step: number) => new Date(epoch + step * 60_000);
const iso = (step: number) => t(step).toISOString();

afterEach(() => {
  seam.whileWaiting = null;
  vi.restoreAllMocks();
  while (roots.length > 0) removeTempProject(roots.pop()!);
});

function project(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'paqad-interrupt-')));
  roots.push(root);
  mkdirSync(join(root, '.paqad'), { recursive: true });
  writeFileSync(join(root, PATHS.FRAMEWORK_PATH), '~/.paqad-ai/current\n');
  return root;
}

function routeFeature(root: string, sessionId: string): void {
  writeWorkflowState(root, sessionId, {
    active: { workflow: 'feature-development', lane: 'full', reason: 'a full change' },
    paused: [],
  });
}

function lane(
  root: string,
  stages: { done?: string[]; running?: string | null } = {},
  sessionId = A,
  issue = 'ORD-9',
): string {
  const dir = openFeatureChange(root, sessionId, {
    adapter: 'claude-code',
    title: `${issue} interrupt stop`,
    issue,
    lane: 'full',
  });
  persistLedgerSessionId(root, sessionId);
  routeFeature(root, sessionId);
  for (const stage of stages.done ?? []) {
    recordMarkedStage(root, { sessionId, stage, phase: 'start' });
    recordMarkedStage(root, { sessionId, stage, phase: 'end' });
  }
  const running = stages.running === undefined ? 'planning' : stages.running;
  if (running) recordMarkedStage(root, { sessionId, stage: running, phase: 'start' });
  return dir;
}

function opened(stages: { done?: string[]; running?: string | null } = {}) {
  const root = project();
  const dir = lane(root, stages);
  return { root, dir, change: featureChangeKey(dir) };
}

function joinSession(root: string, dir: string, sessionId = B): void {
  expect(resumeFeatureByRef(root, sessionId, dir)).toBe(dir);
  routeFeature(root, sessionId);
}

function mark(root: string, stage: string, phase: 'start' | 'end', step: number): void {
  const marked = recordMarkedStage(root, { sessionId: A, stage, phase, now: () => t(step) });
  expect(marked.ok).toBe(true);
}

const interruptInput = (over: Record<string, unknown> = {}) =>
  JSON.stringify({
    session_id: A,
    hook_event_name: 'Interrupt',
    source: 'user',
    reason: 'stop',
    ...over,
  });

const esc = (root: string, step: number, over: Record<string, unknown> = {}) =>
  handleUsageHook(root, interruptInput(over), t(step));

const limit = (root: string, step: number) =>
  handleUsageHook(
    root,
    JSON.stringify({ session_id: A, hook_event_name: 'StopFailure', error: 'rate_limit' }),
    t(step),
  );

const notice = (root: string, type: string, step: number) =>
  handleUsageHook(
    root,
    JSON.stringify({ session_id: A, hook_event_name: 'Notification', notification_type: type }),
    t(step),
  );

const prompt = (root: string, step: number, sessionId = A, words = 'please fix the wording') =>
  promptContinueContext(root, sessionId, words, t(step));

const resume = (root: string, step: number, sessionId = A) =>
  promptContinueContext(root, sessionId, 'continue paqad', t(step));

function onceAtLock(lockEnd: string, act: () => void): void {
  seam.whileWaiting = (lockDir) => {
    if (!lockDir.endsWith(lockEnd)) return;
    seam.whileWaiting = null;
    act();
  };
}

const stopIn = (root: string, sessionId = A) => readUsageStopFile(root, sessionId).stop;
const claimIn = (root: string, sessionId = A) => readUsageStopFile(root, sessionId).continued;
const bytes = (root: string, sessionId = A) =>
  readFileSync(hudUsageStopPath(root, sessionId), 'utf8');

const interruptAt = (step: number, stage = 'planning') => ({
  cause: 'interrupt',
  stage,
  stopped_at: iso(step),
});
const limitAt = (step: number) => ({ cause: 'usage_limit', stopped_at: iso(step) });

function shown(root: string, sessionId = A): string {
  const { headline } = buildHudSnapshot(root, sessionId);
  if (headline.row === 15) return 'running';
  return headline.note ? `${headline.text} ${headline.note}` : headline.text;
}

function agentRow(
  root: string,
  dir: string,
  status: 'started' | 'completed',
  over: Record<string, unknown> = {},
  sessionId = A,
) {
  return appendFeatureStageRow(root, sessionId, dir, {
    kind: STAGE_AGENT_KIND,
    stage: 'planning',
    event_status: status,
    agent: 'paqad-planning',
    agent_id: 'agent-7',
    tokens_used: 1,
    tokens_not_recarried: 1,
    estimate: false,
    ...over,
  });
}

async function statusLine(root: string, sessionId = A): Promise<string> {
  let out = '';
  const write = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
    out += String(chunk);
    return true;
  });
  const args = ['node', 'status', '--project-root', root, '--session', sessionId];
  await createStatusCommand().parseAsync(args);
  write.mockRestore();
  return out.split('\n')[0]!;
}

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? filesUnder(path) : [path];
  });
}

describe('AC-54: the event table', () => {
  it('EV-1: a usage limit is stored and shown as a usage limit', () => {
    const { root } = opened();
    limit(root, 1);
    expect(stopIn(root)).toMatchObject(limitAt(1));
    expect(claimIn(root)).toBeNull();
    expect(shown(root)).toBe(LIMIT_SHOWN);
  });

  it('EV-2: an interrupt is stored and shown as an interrupt', () => {
    const { root } = opened();
    expect(esc(root, 1).action).toBe('recorded');
    expect(stopIn(root)).toMatchObject(interruptAt(1));
    expect(claimIn(root)).toBeNull();
    expect(shown(root)).toBe(INTERRUPT_SHOWN);
  });

  it('EV-3 AC-21: a second interrupt with no prompt between keeps the first and leaves the file as it is', () => {
    const { root } = opened();
    esc(root, 1);
    const before = bytes(root);
    expect(esc(root, 2)).toEqual({ action: 'not-recorded', detail: 'already-recorded' });
    expect(bytes(root)).toBe(before);
    expect(stopIn(root)).toMatchObject(interruptAt(1));
    expect(claimIn(root)).toBeNull();
    expect(shown(root)).toBe(INTERRUPT_SHOWN);
  });

  it('EV-4 AC-23: an interrupt with no prompt after a usage limit keeps the limit and its reset time', () => {
    const { root } = opened();
    limit(root, 1);
    const path = hudUsageStopPath(root, A);
    const file = JSON.parse(readFileSync(path, 'utf8'));
    writeFileSync(path, JSON.stringify({ ...file, stop: { ...file.stop, resets_at: iso(90) } }));
    expect(esc(root, 2)).toEqual({ action: 'not-recorded', detail: 'already-recorded' });
    expect(stopIn(root)).toMatchObject({ ...limitAt(1), resets_at: iso(90) });
    expect(claimIn(root)).toBeNull();
    expect(shown(root)).toMatch(/^Paused by usage limit at planning/);
  });

  it('EV-5 AC-23: an interrupt after a prompt replaces the usage limit', () => {
    const { root } = opened();
    limit(root, 1);
    prompt(root, 2);
    expect(esc(root, 3).action).toBe('recorded');
    expect(stopIn(root)).toMatchObject(interruptAt(3));
    expect(claimIn(root)).toBeNull();
    expect(shown(root)).toBe(INTERRUPT_SHOWN);
  });

  it('EV-6 AC-24: a usage limit replaces an interrupt', () => {
    const { root } = opened();
    esc(root, 1);
    expect(limit(root, 2).action).toBe('recorded');
    expect(stopIn(root)).toMatchObject(limitAt(2));
    expect(claimIn(root)).toBeNull();
    expect(shown(root)).toBe(LIMIT_SHOWN);
  });

  it('EV-7: an interrupt on the next stage replaces a usage limit of a stage that ended', () => {
    const { root } = opened();
    limit(root, 1);
    mark(root, 'planning', 'end', 2);
    mark(root, 'specification', 'start', 3);
    expect(esc(root, 4).action).toBe('recorded');
    expect(stopIn(root)).toMatchObject(interruptAt(4, 'specification'));
    expect(claimIn(root)).toBeNull();
    expect(shown(root)).toBe('Interrupted at specification · say "continue paqad"');
  });

  it('EV-8: the next prompt clears an interrupt and the stage shows as running', () => {
    const { root } = opened();
    esc(root, 1);
    expect(prompt(root, 2)).toBeNull();
    expect(stopIn(root)).toBeNull();
    expect(claimIn(root)).toBeNull();
    expect(shown(root)).toBe('running');
  });

  it('EV-9 AC-29: a prompt keeps a usage limit and only writes its own time', () => {
    const { root } = opened();
    limit(root, 1);
    prompt(root, 2);
    expect(stopIn(root)).toMatchObject(limitAt(1));
    expect(readUsageStopFile(root, A)).toMatchObject({
      cleared_at: null,
      continued: null,
      last_prompt_at: iso(2),
    });
    expect(shown(root)).toBe(LIMIT_SHOWN);
  });

  it('EV-10 AC-25: an interrupt hook that started before the prompt and writes after it stores nothing', () => {
    const { root } = opened();
    prompt(root, 2);
    expect(esc(root, 1)).toEqual({ action: 'not-recorded', detail: 'older-than-prompt' });
    expect(stopIn(root)).toBeNull();
    expect(claimIn(root)).toBeNull();
    expect(shown(root)).toBe('running');
  });

  it('EV-11 AC-25: an interrupt that started at the same time as the prompt stores nothing', () => {
    const { root } = opened();
    prompt(root, 1);
    expect(esc(root, 1)).toEqual({ action: 'not-recorded', detail: 'older-than-prompt' });
    expect(stopIn(root)).toBeNull();
    expect(claimIn(root)).toBeNull();
    expect(shown(root)).toBe('running');
  });

  it('EV-12 AC-26: a slow prompt hook that started before the interrupt keeps the stop', () => {
    const { root } = opened();
    esc(root, 2);
    prompt(root, 1);
    expect(stopIn(root)).toMatchObject(interruptAt(2));
    expect(claimIn(root)).toBeNull();
    expect(shown(root)).toBe(INTERRUPT_SHOWN);
  });

  it('EV-13 AC-51: a continue clears the interrupt, claims the stage and shows it as running', () => {
    const { root } = opened();
    esc(root, 1);
    expect(resume(root, 2)).toContain('restart planning');
    expect(stopIn(root)).toBeNull();
    expect(claimIn(root)).toMatchObject({ stage: 'planning', at: iso(2) });
    expect(shown(root)).toBe('running');
    const entry = buildHudSnapshot(root, A).timeline.find((row) => row.kind === 'continue');
    expect(entry?.note).toMatch(/^Continued after a stop/);
  });

  it('EV-14: a second continue with no interrupt between says already resumed', () => {
    const { root } = opened();
    resume(root, 1);
    expect(resume(root, 2)).toContain('already resumed');
    expect(stopIn(root)).toBeNull();
    expect(claimIn(root)).toMatchObject({ at: iso(1) });
  });

  it('EV-15 AC-27: an interrupt after a continue is stored and releases the claim', () => {
    const { root } = opened();
    resume(root, 1);
    expect(esc(root, 2).action).toBe('recorded');
    expect(stopIn(root)).toMatchObject(interruptAt(2));
    expect(claimIn(root)).toBeNull();
    expect(shown(root)).toBe(INTERRUPT_SHOWN);
    expect(buildHudSnapshot(root, A).timeline.some((row) => row.kind === 'continue')).toBe(false);
  });

  it('EV-16 AC-30: continue, interrupt, a prompt and a second continue restarts the stage', () => {
    const { root } = opened();
    resume(root, 1);
    esc(root, 2);
    prompt(root, 3);
    const text = resume(root, 4);
    expect(text).toContain('restart planning');
    expect(text).not.toContain('already resumed');
    expect(stopIn(root)).toBeNull();
    expect(claimIn(root)).toMatchObject({ at: iso(4) });
  });

  it('EV-17: an interrupt hook older than the continue stores nothing and keeps the claim', () => {
    const { root } = opened();
    resume(root, 2);
    expect(esc(root, 1).action).toBe('not-recorded');
    expect(stopIn(root)).toBeNull();
    expect(claimIn(root)).toMatchObject({ at: iso(2) });
    expect(shown(root)).toBe('running');
  });

  it('EV-18: a late usage limit for the stage run a continue cleared stores nothing', () => {
    const { root } = opened();
    resume(root, 1);
    expect(limit(root, 2)).toEqual({ action: 'not-recorded', detail: 'older-than-clear' });
    expect(stopIn(root)).toBeNull();
    expect(claimIn(root)).toMatchObject({ at: iso(1) });
    expect(shown(root)).toBe('running');
  });

  it('EV-19: a usage limit after the interrupt released the claim is stored', () => {
    const { root } = opened();
    resume(root, 1);
    esc(root, 2);
    expect(limit(root, 3).action).toBe('recorded');
    expect(stopIn(root)).toMatchObject(limitAt(3));
    expect(claimIn(root)).toBeNull();
    expect(shown(root)).toBe(LIMIT_SHOWN);
  });

  it('EV-20: with a live stage agent nothing is stored, a stored stop stays and an older claim is released', () => {
    const { root, dir } = opened();
    resume(root, 1);
    agentRow(root, dir, 'started');
    expect(esc(root, 2)).toEqual({ action: 'not-recorded', detail: 'stage-agent-live' });
    expect(stopIn(root)).toBeNull();
    expect(claimIn(root)).toBeNull();
    expect(shown(root)).toBe('running');

    const held = opened();
    limit(held.root, 1);
    agentRow(held.root, held.dir, 'started');
    prompt(held.root, 2);
    esc(held.root, 3);
    expect(stopIn(held.root)).toMatchObject(limitAt(1));
  });

  it('EV-21: once the live stage agent returned, the interrupt is stored', () => {
    const { root, dir } = opened();
    resume(root, 1);
    agentRow(root, dir, 'started');
    agentRow(root, dir, 'completed');
    expect(esc(root, 2).action).toBe('recorded');
    expect(stopIn(root)).toMatchObject(interruptAt(2));
    expect(claimIn(root)).toBeNull();
    expect(shown(root)).toBe(INTERRUPT_SHOWN);
  });

  it('EV-22 AC-34: a continue after an unrecorded interrupt names the live agent to check, wait for, resume or replace', () => {
    const { root, dir } = opened();
    agentRow(root, dir, 'started');
    esc(root, 1);
    expect(stopIn(root)).toBeNull();
    const outcome = continueLane(root, { sessionId: A, source: 'prompt', startedAt: t(2) });
    expect(outcome.status).toBe('continued');
    expect(claimIn(root)).toMatchObject({ at: iso(2) });
    expect(outcome.context).toMatch(
      /First check whether stage agent agent-7 .*still runs.*wait for it.*resume it.*dispatch a new one only when the host reports it gone/s,
    );
    expect(outcome.context!.split('\n').at(-1)).toBe(
      '[paqad] Run the planning stage again (its stage begin, then its stage agent) only when it has not ended and no stage agent named above still runs it or can be resumed for it; do not run a finished stage again.',
    );
    expect(shown(root)).toBe('running');
  });

  it('EV-23 AC-35: an auto-resume notice leaves an interrupt stop byte for byte as it is', () => {
    for (const type of NOTICES) {
      const { root } = opened();
      esc(root, 1);
      const before = bytes(root);
      expect(notice(root, type, 2).action).toBe('ignored');
      expect(bytes(root)).toBe(before);
      expect(claimIn(root)).toBeNull();
      expect(shown(root)).toBe(INTERRUPT_SHOWN);
    }
  });

  it('EV-24 AC-36: a prompt in another session keeps the interrupt of this one', () => {
    const { root, dir } = opened();
    esc(root, 1);
    joinSession(root, dir);
    prompt(root, 2, B);
    expect(stopIn(root)).toMatchObject(interruptAt(1));
    expect(stopIn(root, B)).toBeNull();
    expect(claimIn(root)).toBeNull();
    expect(shown(root)).toBe(INTERRUPT_SHOWN);
    expect(usageStopSessionStartText(root)).toContain('Interrupted at planning');
  });

  it('EV-25 AC-36: a continue in another session clears the interrupt of this one', () => {
    const { root, dir } = opened();
    esc(root, 1);
    joinSession(root, dir);
    expect(resume(root, 2, B)).toContain('restart planning');
    expect(stopIn(root)).toBeNull();
    expect(stopIn(root, B)).toBeNull();
    expect(claimIn(root, B)).toMatchObject({ at: iso(2) });
  });

  it('EV-26 AC-31: an interrupt in another session releases the claim of this one, so that session can continue', () => {
    const { root, dir } = opened();
    resume(root, 1);
    joinSession(root, dir);
    appendFeatureStageRow(root, B, dir, { kind: 'stage_start', stage: 'planning' });
    expect(esc(root, 2, { session_id: B }).action).toBe('recorded');
    prompt(root, 3, B);
    expect(resume(root, 4, B)).toContain('restart planning');
    expect(stopIn(root)).toBeNull();
    expect(stopIn(root, B)).toBeNull();
    expect(claimIn(root)).toBeNull();
    expect(claimIn(root, B)).toMatchObject({ at: iso(4) });
  });

  it('EV-27 AC-32: an interrupt on another change keeps the claim of this one', () => {
    const { root } = opened();
    resume(root, 1);
    lane(root, {}, B, 'ORD-10');
    expect(esc(root, 2, { session_id: B }).action).toBe('recorded');
    expect(stopIn(root, B)).toMatchObject(interruptAt(2));
    expect(claimIn(root)).toMatchObject({ at: iso(1) });
    expect(resume(root, 3)).toContain('already resumed');
    expect(shown(root, B)).toBe(INTERRUPT_SHOWN);
  });

  it('EV-28: a late interrupt after a continue from the terminal is stored here, and the stage does not start twice', () => {
    const { root, dir } = opened();
    const terminal = { sessionId: T, source: 'command' as const, feature: dir };
    expect(continueLane(root, { ...terminal, startedAt: t(2) }).status).toBe('continued');
    expect(esc(root, 1).action).toBe('recorded');
    expect(stopIn(root)).toMatchObject(interruptAt(1));
    expect(claimIn(root, T)).toMatchObject({ at: iso(2) });
    expect(shown(root)).toBe(INTERRUPT_SHOWN);
    expect(continueLane(root, { ...terminal, startedAt: t(3) }).status).toBe('already-resumed');
    mark(root, 'planning', 'start', 4);
    expect(shown(root)).toBe('running');
  });

  it('EV-29 AC-41: a closed change, an ended stage and a restarted stage hide the interrupt everywhere', async () => {
    const after: Record<string, (root: string) => void> = {
      closed: (root) => closeActiveFeature(root, A, () => t(2)),
      ended: (root) => mark(root, 'planning', 'end', 2),
      restarted: (root) => mark(root, 'planning', 'start', 2),
    };
    for (const [name, act] of Object.entries(after)) {
      const { root } = opened();
      esc(root, 1);
      expect(await statusLine(root), name).toContain('Interrupted');
      act(root);
      expect(stopIn(root), name).toMatchObject(interruptAt(1));
      expect(claimIn(root), name).toBeNull();
      expect(shown(root), name).not.toContain('Interrupted');
      expect(await statusLine(root), name).not.toContain('Interrupted');
      expect(usageStopSessionStartText(root) ?? '', name).not.toContain('Interrupted');
    }
  });

  it('EV-30 AC-18: with no open change or no open stage an interrupt stores nothing and keeps the claims', () => {
    const none = project();
    expect(esc(none, 1)).toEqual({ action: 'not-recorded', detail: 'no-open-change' });
    expect(existsSync(hudUsageStopPath(none, A))).toBe(false);

    const { root } = opened();
    resume(root, 1);
    recordMarkedStage(root, { sessionId: A, stage: 'planning', phase: 'end' });
    const before = bytes(root);
    expect(esc(root, 2)).toEqual({ action: 'not-recorded', detail: 'no-running-stage' });
    expect(bytes(root)).toBe(before);
    expect(claimIn(root)).toMatchObject({ at: iso(1) });
    expect(shown(root)).not.toContain('Interrupted');
    expect(resume(root, 3)).toContain('there is nothing to continue');
  });

  it('EV-31: an interrupt from any source but the user stores nothing and keeps the claims', () => {
    const { root } = opened();
    resume(root, 1);
    const before = bytes(root);
    for (const source of ['session', 'system', 'User', '', 7, null, undefined]) {
      expect(esc(root, 2, { source }).action, String(source)).toBe('ignored');
    }
    expect(bytes(root)).toBe(before);
    expect(claimIn(root)).toMatchObject({ at: iso(1) });
    expect(shown(root)).toBe('running');
  });
});

describe('AC-30: a continue after an interrupt in every order', () => {
  type Step = 'interrupt' | 'prompt' | 'continue';

  const orders = (steps: Step[]): Step[][] =>
    steps.length === 0
      ? [[]]
      : [...new Set(steps)].flatMap((first) => {
          const rest = steps.toSpliced(steps.indexOf(first), 1);
          return orders(rest).map((order) => [first, ...order]);
        });

  const cases = [
    ...orders(['interrupt', 'prompt', 'continue', 'interrupt']),
    ...orders(['interrupt', 'continue', 'continue', 'interrupt']),
  ].map((order) => ({ order, name: order.join(', ') }));

  it.each(cases)('$name: the next continue restarts, and a repeated one does not', ({ order }) => {
    for (const running of [-1, ...order.keys()]) {
      if (running >= 0 && (order[running] !== 'continue' || !order[running + 1])) continue;
      const { root } = opened();
      const label = `step ${running} still runs at the next step`;
      let interruptedAt = -1;
      let starts = 0;
      const go = (index: number): void => {
        const step = order[index] ?? 'continue';
        if (step === 'prompt') prompt(root, index);
        if (step === 'interrupt') {
          esc(root, index);
          interruptedAt = index;
          starts = 0;
        }
        if (step !== 'continue') return;
        if (index === running) onceAtLock('.continue.lock', () => go(index + 1));
        const text = resume(root, index)!;
        const newerInterrupt = interruptedAt > index;
        if (text.includes('restart planning') && !newerInterrupt) starts += 1;
        expect(starts, label).toBe(newerInterrupt ? 0 : 1);
        expect(text.includes('interrupted again'), label).toBe(newerInterrupt);
      };
      for (let index = 0; index < order.length + 2; index += 1) {
        go(index);
        if (index !== running) continue;
        if (seam.whileWaiting === null) index += 1;
        seam.whileWaiting = null;
      }
    }
  });
});

describe('recording an interrupt', () => {
  it.each(['stop', 'permission_denied', 'rewind', 'other', 'a-later-value', undefined])(
    'AC-16 AC-39: reason %s stores the cause, the change, the stage and the time, and nothing else',
    (reason) => {
      const { root, change } = opened({ done: ['planning'], running: 'specification' });
      expect(esc(root, 1, { reason, via: 'keyboard' }).action).toBe('recorded');
      expect(JSON.parse(bytes(root)).stop).toEqual({
        cause: 'interrupt',
        change,
        stage: 'specification',
        stopped_at: iso(1),
      });
    },
  );

  it('AC-17: input that is not usable stores nothing, throws nothing and leaves at most one fixed log line', () => {
    const cases: Array<[string, string, number]> = [
      ['session source', interruptInput({ source: 'session' }), 0],
      ['system source', interruptInput({ source: 'system' }), 0],
      ['missing source', interruptInput({ source: undefined }), 1],
      ['a source that is not text', interruptInput({ source: { a: 1 } }), 1],
      ['an unknown source', interruptInput({ source: MARKER }), 1],
      ['an empty session id', interruptInput({ session_id: '  ' }), 0],
      ['a session id that is not text', interruptInput({ session_id: 7 }), 0],
      ['an array', '[]', 1],
      ['null', 'null', 1],
      ['nothing', '', 1],
      ['broken JSON', `{"source": "user", "${MARKER}`, 1],
    ];
    for (const [name, raw, lines] of cases) {
      const { root } = opened();
      const log = join(root, PATHS.LOGS_DIR, 'hooks.log');
      const read = () => (existsSync(log) ? readFileSync(log, 'utf8') : '');
      const before = read();
      expect(handleUsageHook(root, raw, t(1)).action, name).toBe('ignored');
      expect(existsSync(hudUsageStopPath(root, A)), name).toBe(false);
      const added = read().slice(before.length);
      expect(added.split('\n').filter(Boolean), name).toHaveLength(lines);
      expect(added, name).not.toContain(MARKER);
    }
  });

  it('AC-17 AC-38: the hook process exits 0 on every input and writes none of its words', () => {
    const { root } = opened();
    const hook = join(process.cwd(), 'runtime', 'hooks', 'usage-limit-stop.mjs');
    const words = {
      prompt: MARKER,
      last_assistant_message: MARKER,
      reason: MARKER,
      via: MARKER,
    };
    const inputs = [
      interruptInput({ cwd: root, source: 'system', ...words }),
      interruptInput({ cwd: root, source: undefined, ...words }),
      '[]',
      `{"session_id": "${A}", "prompt": "${MARKER}`,
      interruptInput({ cwd: root, ...words }),
    ];
    for (const input of inputs) {
      expect(existsSync(hudUsageStopPath(root, A))).toBe(false);
      const run = spawnSync(process.execPath, [hook], {
        input,
        cwd: root,
        encoding: 'utf8',
        timeout: 20_000,
        env: { ...process.env, PAQAD_PROJECT_ROOT: root },
      });
      expect(run.status).toBe(0);
      expect(run.stdout).toBe('');
    }
    expect(stopIn(root)).toMatchObject({ cause: 'interrupt', stage: 'planning' });
    for (const path of filesUnder(join(root, '.paqad'))) {
      expect(readFileSync(path, 'utf8'), path).not.toContain(MARKER);
    }
  });

  it('AC-19: a live agent on the same stage, another stage or from another session blocks the record, never a usage limit', () => {
    const cases: Array<[Record<string, unknown>, string]> = [
      [{}, A],
      [{ stage: 'review', agent: 'paqad-review' }, A],
      [{ agent_id: 'agent-9' }, B],
    ];
    for (const [over, sessionId] of cases) {
      const { root, dir } = opened();
      agentRow(root, dir, 'started', over, sessionId);
      expect(esc(root, 1)).toEqual({ action: 'not-recorded', detail: 'stage-agent-live' });
      expect(existsSync(hudUsageStopPath(root, A))).toBe(false);
      expect(shown(root)).toBe('running');
      expect(limit(root, 2).action).toBe('recorded');
    }
  });

  it('AC-20: an agent resumed for the next stage blocks the record until it completes or its session is released', () => {
    const release: Array<(root: string, dir: string, hash: string) => void> = [
      (root, dir) => {
        agentRow(root, dir, 'completed', { stage: 'specification' });
      },
      (root, dir, hash) => {
        appendFeatureStageRow(root, B, dir, {
          kind: RECORD_REPAIR_KIND,
          reason: STAGE_AGENT_SESSION_RELEASE,
          releases: [hash],
        });
      },
    ];
    for (const act of release) {
      const { root, dir } = opened({ running: null });
      agentRow(root, dir, 'started');
      agentRow(root, dir, 'completed');
      recordMarkedStage(root, { sessionId: A, stage: 'specification', phase: 'start' });
      const row = agentRow(root, dir, 'started', { stage: 'specification' });
      expect(esc(root, 1).detail).toBe('stage-agent-live');
      expect(stopIn(root)).toBeNull();
      act(root, dir, row.content_hash);
      expect(esc(root, 2).action).toBe('recorded');
      expect(stopIn(root)).toMatchObject(interruptAt(2, 'specification'));
    }
  });

  it('a lock left behind by an unrelated session neither delays nor loses the interrupt', () => {
    const { root } = opened();
    lane(root, {}, B, 'ORD-10');
    prompt(root, 1, B);
    mkdirSync(`${hudUsageStopPath(root, B)}.lock`);
    const before = Date.now();
    expect(esc(root, 2).action).toBe('recorded');
    expect(Date.now() - before).toBeLessThan(4_000);
    expect(stopIn(root)).toMatchObject(interruptAt(2));
  });

  it('a claim renewed while the interrupt waits for the lock is kept', () => {
    const { root } = opened();
    resume(root, 1);
    const lock = `${hudUsageStopPath(root, A)}.lock`;
    const renew = () => {
      const file = readUsageStopFile(root, A);
      const renewed = { ...file, continued: { ...file.continued, at: iso(3) } };
      writeFileSync(hudUsageStopPath(root, A), JSON.stringify(renewed));
    };
    onceAtLock(lock, () => onceAtLock(lock, renew));
    esc(root, 2);
    expect(seam.whileWaiting).toBeNull();
    expect(claimIn(root)).toMatchObject({ at: iso(3) });
  });

  it('AC-30: a claim a slow continue writes just before the interrupt is stored is released', () => {
    const { root } = opened();
    onceAtLock(`${hudUsageStopPath(root, A)}.lock`, () => resume(root, 1));
    expect(esc(root, 2).action).toBe('recorded');
    expect(seam.whileWaiting).toBeNull();
    expect(stopIn(root)).toMatchObject(interruptAt(2));
    expect(claimIn(root)).toBeNull();
    prompt(root, 3);
    expect(resume(root, 4)).toContain('restart planning');
  });

  it('a lock left behind by an unrelated session neither delays nor fails a continue', () => {
    const { root } = opened();
    lane(root, {}, B, 'ORD-10');
    prompt(root, 1, B);
    esc(root, 2);
    mkdirSync(`${hudUsageStopPath(root, B)}.lock`);
    const before = Date.now();
    expect(resume(root, 3)).toContain('restart planning');
    expect(Date.now() - before).toBeLessThan(4_000);
    expect(stopIn(root)).toBeNull();
  });

  it('a stop renewed in another session while the continue waits for its lock is kept', () => {
    const { root, dir } = opened();
    esc(root, 1);
    joinSession(root, dir);
    seam.whileWaiting = (lockDir) => {
      if (lockDir !== `${hudUsageStopPath(root, A)}.lock`) return;
      seam.whileWaiting = null;
      const file = readUsageStopFile(root, A);
      const renewed = { ...file, stop: { ...file.stop, stopped_at: iso(3) } };
      writeFileSync(hudUsageStopPath(root, A), JSON.stringify(renewed));
    };
    resume(root, 2, B);
    expect(seam.whileWaiting).toBeNull();
    expect(stopIn(root)).toMatchObject(interruptAt(3));
  });

  it('AC-25: an interrupt hook older than a continue in another session stores nothing', () => {
    const { root, dir } = opened();
    esc(root, 1);
    joinSession(root, dir);
    resume(root, 3, B);
    expect(esc(root, 2)).toEqual({ action: 'not-recorded', detail: 'older-than-clear' });
    expect(stopIn(root)).toBeNull();
    expect(claimIn(root, B)).toMatchObject({ at: iso(3) });
  });

  it('AC-34: a live agent with no id is named by its agent name, and an agent of another session is not named', () => {
    const { root, dir } = opened();
    agentRow(root, dir, 'started', { agent_id: undefined });
    expect(resume(root, 1)).toContain('stage agent paqad-planning of this session');
    const other = opened();
    agentRow(other.root, other.dir, 'started', {}, B);
    const outcome = continueLane(other.root, {
      sessionId: A,
      source: 'command',
      feature: other.dir,
    });
    expect(outcome.status).toBe('continued');
    expect(outcome.context).not.toContain('stage agent agent-7');
  });

  it('AC-22: one continue clears two interrupts in a row and starts the stage once', () => {
    const { root } = opened();
    esc(root, 1);
    esc(root, 2);
    expect(resume(root, 3)).toContain('restart planning');
    expect(stopIn(root)).toBeNull();
    expect(resume(root, 4)).toContain('already resumed');
  });

  it('AC-32: an interrupt on another stage, or only a prompt, keeps the claim', () => {
    const { root } = opened();
    resume(root, 1);
    prompt(root, 2);
    expect(claimIn(root)).toMatchObject({ at: iso(1) });
    expect(resume(root, 3)).toContain('already resumed');
    recordMarkedStage(root, { sessionId: A, stage: 'planning', phase: 'end' });
    recordMarkedStage(root, { sessionId: A, stage: 'specification', phase: 'start' });
    expect(esc(root, 4).action).toBe('recorded');
    expect(claimIn(root)).toMatchObject({ stage: 'planning', at: iso(1) });
  });

  it('AC-40: a session id with path parts creates or changes no file outside the HUD folder and the log', () => {
    const { root } = opened();
    const bad = '../../escape';
    lane(root, {}, bad, 'ORD-11');
    const log = join(root, PATHS.LOGS_DIR, 'hooks.log');
    const outside = () =>
      filesUnder(root)
        .filter((path) => !path.startsWith(join(root, PATHS.HUD_DIR)) && path !== log)
        .map((path) => [path, readFileSync(path, 'utf8')]);
    const before = outside();
    expect(esc(root, 1, { session_id: bad }).action).toBe('recorded');
    expect(outside()).toEqual(before);
    expect(readdirSync(join(root, PATHS.HUD_DIR)).join(' ')).toContain('escape.usage-stop.json');
  });
});

describe('clearing an interrupt', () => {
  const COMPLETED = '<task-notification>\n<status>completed</status>\n</task-notification>';

  it.each([
    ['an ordinary prompt', 'fix the wording'],
    ['an empty prompt', ''],
    ['a completion notice', COMPLETED],
    ['more words after the continue words', 'continue paqad please'],
  ])('AC-28: %s clears the stop, adds no text and leaves the stage open', (_name, words) => {
    const { root } = opened();
    esc(root, 1);
    expect(prompt(root, 2, A, words)).toBeNull();
    expect(readUsageStopFile(root, A)).toMatchObject({
      stop: null,
      cleared_at: null,
      last_prompt_at: iso(2),
    });
    expect(shown(root)).toBe('running');
  });

  it('AC-28: "Continue Paqad." counts as a continue', () => {
    const { root } = opened();
    esc(root, 1);
    expect(prompt(root, 2, A, 'Continue Paqad.')).toContain('restart planning');
  });

  it('a prompt never moves its stored time back, and writes nothing with no open change and no interrupt', () => {
    const { root } = opened();
    prompt(root, 5);
    prompt(root, 3);
    expect(readUsageStopFile(root, A).last_prompt_at).toBe(iso(5));
    const idle = project();
    expect(prompt(idle, 1)).toBeNull();
    expect(existsSync(hudUsageStopPath(idle, A))).toBe(false);
  });

  it('a prompt that started at the same time as a stored interrupt clears it', () => {
    const { root } = opened();
    esc(root, 1);
    prompt(root, 1);
    expect(stopIn(root)).toBeNull();
  });

  it('a slow continue that started before the interrupt keeps the stop and takes no claim', () => {
    const { root } = opened();
    esc(root, 2);
    resume(root, 1);
    expect(stopIn(root)).toMatchObject(interruptAt(2));
    expect(claimIn(root)).toBeNull();
    expect(shown(root)).toBe(INTERRUPT_SHOWN);
    expect(resume(root, 3)).toContain('restart planning');
    expect(stopIn(root)).toBeNull();
    expect(claimIn(root)).toMatchObject({ at: iso(3) });
  });

  it.each([[[]], [[3]]])(
    'AC-30: a second interrupt while a continue clears the first is kept, with prompts at %j after it',
    (prompts) => {
      const { root } = opened();
      esc(root, 0);
      onceAtLock('.continue.lock', () => expect(esc(root, 2).action).toBe('recorded'));
      resume(root, 1);
      expect(seam.whileWaiting).toBeNull();
      expect(stopIn(root)).toMatchObject(interruptAt(2));
      expect(claimIn(root)).toBeNull();
      for (const step of prompts) prompt(root, step);
      expect(resume(root, 4)).toContain('restart planning');
      expect(claimIn(root)).toMatchObject({ at: iso(4) });
    },
  );

  it('a continue that finds a newer interrupt says the stage was interrupted again and starts nothing', () => {
    const { root, dir, change } = opened();
    const again = `planning of ${dir} was interrupted again. Say "continue paqad" to restart it.`;
    esc(root, 2);
    expect(resume(root, 1)).toBe(`[paqad] ${again}`);
    const outcome = continueLane(root, {
      sessionId: A,
      source: 'command',
      startedAt: t(1),
      stash: true,
    });
    expect(outcome).toMatchObject({ status: 'interrupted', dir, change, stage: 'planning' });
    expect(outcome.lines).toEqual([again]);
    expect(outcome.context).toBeNull();
    expect(readUsageStopFile(root, A).pending_context).toBeNull();
    expect(buildHudSnapshot(root, A).timeline.some((row) => row.kind === 'continue')).toBe(false);
    const log = readFileSync(join(root, PATHS.LOGS_DIR, 'hooks.log'), 'utf8');
    expect(log).not.toContain('usage-limit-stop: continued');
    expect(log).toContain(`not continued ${change}/planning (command); a newer interrupt is kept`);
  });

  it('after a slow continue and a newer interrupt, a prompt clears the stop and the next continue restarts', () => {
    const { root } = opened();
    esc(root, 2);
    continueLane(root, { sessionId: A, source: 'command', startedAt: t(1), stash: true });
    expect(prompt(root, 3)).toBeNull();
    expect(stopIn(root)).toBeNull();
    expect(resume(root, 4)).toContain('restart planning');
  });

  it('a slow continue in another session keeps the newer interrupt of this one', () => {
    const { root, dir } = opened();
    esc(root, 2);
    joinSession(root, dir);
    resume(root, 1, B);
    expect(stopIn(root)).toMatchObject(interruptAt(2));
    expect(claimIn(root, B)).toBeNull();
    prompt(root, 3);
    expect(resume(root, 4, B)).toContain('restart planning');
    expect(stopIn(root)).toBeNull();
  });

  it('a prompt clears an interrupt whose change is no longer open in the session', () => {
    const { root } = opened();
    esc(root, 1);
    closeActiveFeature(root, A);
    prompt(root, 2);
    expect(stopIn(root)).toBeNull();
  });
});

describe('reading and showing the stop', () => {
  const oldStop = (change: string) => ({
    error: 'rate_limit',
    change,
    stage: 'planning',
    stopped_at: iso(1),
    resets_at: null,
    auto_resume: false,
  });

  function writeStop(root: string, stop: unknown): void {
    const path = hudUsageStopPath(root, A);
    mkdirSync(dirname(path), { recursive: true });
    const file = { schema: USAGE_STOP_SCHEMA, stop, cleared_at: null, continued: null };
    writeFileSync(path, JSON.stringify(file));
  }

  it('AC-37: a stop with no cause is a usage limit on every surface', async () => {
    const { root, change } = opened();
    writeStop(root, oldStop(change));
    expect(shown(root)).toBe(LIMIT_SHOWN);
    expect(await statusLine(root)).toBe(`paqad · ${LIMIT_SHOWN}`);
    expect(usageStopSessionStartText(root)).toContain('Paused by usage limit at planning');
  });

  it.each(['later-cause', null, 4])('AC-37: a stop with cause %s is no stop', async (cause) => {
    const { root, change } = opened();
    writeStop(root, { ...oldStop(change), cause });
    expect(stopIn(root)).toBeNull();
    expect(shown(root)).toBe('running');
    expect(await statusLine(root)).not.toContain('at planning');
  });

  it('AC-37: an interrupt with a missing part is no stop', () => {
    const { root, change } = opened();
    const stop = { cause: 'interrupt', change, stage: 'planning', stopped_at: iso(1) };
    for (const broken of [{ change: 4 }, { stage: null }, { stopped_at: 'later' }]) {
      writeStop(root, { ...stop, ...broken });
      expect(stopIn(root)).toBeNull();
    }
    writeStop(root, stop);
    expect(stopIn(root)).toEqual(stop);
  });

  it('AC-41 AC-42 AC-49: status, the HUD text and the session start notice say Interrupted and the stage only', async () => {
    const { root } = opened();
    esc(root, 1);
    const status = await statusLine(root);
    const started = usageStopSessionStartText(root)!;
    const hud = renderHudText(buildHudSnapshot(root, A));
    expect(status).toBe(`paqad · ${INTERRUPT_SHOWN}`);
    expect(hud.split('\n')[0]).toBe(`paqad · ${INTERRUPT_SHOWN}`);
    expect(started).toBe(`[paqad] ${INTERRUPT_SHOWN}, or run \`paqad-ai resume --continue\`.`);
    for (const text of [status, started, hud]) {
      expect(text).not.toMatch(/usage limit|reset time not reported|continues on its own/i);
    }
  });

  it('AC-41: a cleared stop and a stop of a missing change print no line', async () => {
    const { root } = opened();
    esc(root, 1);
    prompt(root, 2);
    expect(await statusLine(root)).not.toContain('Interrupted');
    writeStop(root, {
      cause: 'interrupt',
      change: '01M8NKSK002DYKK3BMQB1FB286',
      stage: 'planning',
      stopped_at: iso(1),
    });
    expect(await statusLine(root)).not.toContain('Interrupted');
  });

  it('AC-43: a hidden newest interrupt lets session start name the older stop that may be shown', () => {
    const { root } = opened();
    limit(root, 1);
    lane(root, {}, B, 'ORD-10');
    esc(root, 2, { session_id: B });
    expect(usageStopSessionStartText(root)).toContain('Interrupted at planning');
    closeActiveFeature(root, B);
    const text = usageStopSessionStartText(root)!;
    expect(text).toContain('Paused by usage limit at planning');
    expect(text).not.toContain('Interrupted');
  });

  it('AC-64: an unknown reason value reaches no file and no text', async () => {
    const { root } = opened();
    esc(root, 1, { reason: MARKER });
    const texts = [
      bytes(root),
      JSON.stringify(buildHudSnapshot(root, A)),
      renderHudText(buildHudSnapshot(root, A)),
      usageStopSessionStartText(root)!,
      await statusLine(root),
    ];
    for (const text of texts) {
      expect(text).not.toContain(MARKER);
      expect(text.toLowerCase()).toContain('interrupt');
    }
  });
});
