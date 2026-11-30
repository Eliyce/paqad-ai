import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  NATIVE_HOOK_EVENTS,
  PAQAD_AUTO_RESUME_MATCHER,
  PAQAD_USAGE_LIMIT_MATCHER,
  buildCodexPluginHookChain,
  buildHostHookChain,
  buildPluginHookChain,
} from '@/adapters/shared/paqad-hooks.js';
import { renderHudText } from '@/cli/commands/status.js';
import { PATHS } from '@/core/constants/paths.js';
import { openFeatureChange } from '@/feature-evidence/stage-ledger.js';
import { hudUsageStopPath } from '@/hud/files.js';
import { buildHudSnapshot } from '@/hud/snapshot.js';
import { writeWorkflowState } from '@/pipeline/workflow-state.js';
import { persistLedgerSessionId } from '@/rag-ledger/session.js';
import { recordMarkedStage } from '@/stage-evidence/live-writer.js';
import {
  RESET_NOT_REPORTED,
  continueLane,
  formatResetTime,
  handleUsageHook,
  isContinuePrompt,
  promptContinueContext,
  readStopFailure,
  readUsageStopFile,
  usageStopNote,
  usageStopSessionStartText,
  type UsageStop,
} from '@/stage-evidence/usage-stop.js';

import { drawDesktopBand } from '../../../runtime/claude-plugin/mod/desktop-band.tsx';
import { buildDesktopBand } from '../../../runtime/claude-plugin/mod/desktop-view.ts';
import { buildBandView, parseSnapshot } from '../../../runtime/claude-plugin/mod/model.ts';
import { removeTempProject } from './temp-project.js';

const SES = 'ses-usage-stop';
const roots: string[] = [];
const SECRET_MESSAGE = 'API Error: secret-assistant-words-7781';
const SECRET_DETAILS = '429 secret-detail-words-9902';

afterEach(() => {
  while (roots.length > 0) removeTempProject(roots.pop()!);
});

function project(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'paqad-usage-stop-')));
  roots.push(root);
  mkdirSync(join(root, '.paqad'), { recursive: true });
  writeFileSync(join(root, PATHS.FRAMEWORK_PATH), '~/.paqad-ai/current\n');
  return root;
}

function lane(root: string, stages: { done: string[]; running: string | null }): string {
  const dir = openFeatureChange(root, SES, {
    adapter: 'claude-code',
    title: 'ORD-9 usage stop',
    issue: 'ORD-9',
    lane: 'full',
  });
  persistLedgerSessionId(root, SES);
  writeWorkflowState(root, SES, {
    active: { workflow: 'feature-development', lane: 'full', reason: 'a full change' },
    paused: [],
  });
  for (const stage of stages.done) {
    recordMarkedStage(root, { sessionId: SES, stage, phase: 'start' });
    recordMarkedStage(root, { sessionId: SES, stage, phase: 'end' });
  }
  if (stages.running) {
    recordMarkedStage(root, { sessionId: SES, stage: stages.running, phase: 'start' });
  }
  return dir;
}

function payload(over: Record<string, unknown> = {}): string {
  return JSON.stringify({
    session_id: SES,
    hook_event_name: 'StopFailure',
    error: 'rate_limit',
    error_details: SECRET_DETAILS,
    last_assistant_message: SECRET_MESSAGE,
    ...over,
  });
}

function notification(type: string): string {
  return JSON.stringify({
    session_id: SES,
    hook_event_name: 'Notification',
    notification_type: type,
    message: SECRET_MESSAGE,
  });
}

const stopOf = (over: Partial<UsageStop> = {}): UsageStop => ({
  error: 'rate_limit',
  change: '01M8NKSK002DYKK3BMQB1FB286',
  stage: 'review',
  stopped_at: '2026-11-30T10:00:00.000Z',
  resets_at: null,
  auto_resume: false,
  ...over,
});

function localAt(hours: number, minutes: number, dayOffset = 0): Date {
  const at = new Date(2026, 10, 30, hours, minutes, 0, 0);
  at.setDate(at.getDate() + dayOffset);
  return at;
}

describe('AC-27: StopFailure records a usage-limit stop only for rate_limit', () => {
  it('AC-27: rate_limit records error kind, change, stage and stop time, and the band offers the continue', () => {
    const root = project();
    lane(root, { done: ['planning', 'specification'], running: 'development' });
    const at = new Date('2026-11-30T10:00:00.000Z');

    expect(handleUsageHook(root, payload(), at).action).toBe('recorded');

    const snapshot = buildHudSnapshot(root, SES);
    expect(snapshot.usage_stop).toMatchObject({
      error: 'rate_limit',
      stage: 'development',
      stopped_at: at.toISOString(),
      resets_at: null,
    });
    expect(snapshot.usage_stop?.change).toMatch(/^[0-9A-Z]{26}$/);
    expect(snapshot.headline).toMatchObject({ text: 'Paused by usage limit', tone: 'warn' });
    expect(snapshot.headline.note).toContain('say "continue paqad"');
  });

  it.each([
    ['billing_error', payload({ error: 'billing_error' })],
    ['authentication_failed', payload({ error: 'authentication_failed' })],
    ['server_error', payload({ error: 'server_error' })],
    ['unknown', payload({ error: 'unknown' })],
    ['a missing error field', payload({ error: undefined })],
    ['invalid JSON', '{"session_id": "ses-usage-stop", "error": "rate_limit"'],
  ])('AC-27: %s records no usage-limit stop', (_name, raw) => {
    const root = project();
    lane(root, { done: [], running: 'planning' });
    expect(['not-a-usage-limit', 'ignored']).toContain(handleUsageHook(root, raw).action);
    expect(readUsageStopFile(root, SES).stop).toBeNull();
    expect(buildHudSnapshot(root, SES).usage_stop).toBeUndefined();
  });

  it('AC-27: reads stdin tolerantly', () => {
    expect(readStopFailure('not json')).toEqual({ kind: 'unreadable' });
    expect(readStopFailure('[]')).toEqual({ kind: 'unreadable' });
    expect(readStopFailure('{"error":"rate_limit"}')).toEqual({ kind: 'usage-limit' });
    expect(readStopFailure('{"error":"max_output_tokens"}')).toEqual({
      kind: 'other-error',
      error: 'max_output_tokens',
    });
  });

  it('AC-27: the hook process exits 0 on invalid JSON and on a non-usage error', () => {
    const root = project();
    const hook = join(process.cwd(), 'runtime', 'hooks', 'usage-limit-stop.mjs');
    for (const input of ['{broken', payload({ error: 'billing_error', cwd: root })]) {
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
    expect(existsSync(hudUsageStopPath(root, SES))).toBe(false);
  });

  it('AC-27: a stop with no open change or no running stage is not recorded', () => {
    const root = project();
    expect(handleUsageHook(root, payload())).toEqual({
      action: 'not-recorded',
      detail: 'no-open-change',
    });
    lane(root, { done: ['planning'], running: null });
    expect(handleUsageHook(root, payload())).toEqual({
      action: 'not-recorded',
      detail: 'no-running-stage',
    });
  });
});

describe('AC-33: the stop record never holds conversation text', () => {
  it('AC-33: the stop file, the snapshot, the band text and the paqad log hold no last_assistant_message or error_details', () => {
    const root = project();
    lane(root, { done: ['planning'], running: 'specification' });
    handleUsageHook(root, payload());
    handleUsageHook(root, notification('quota_auto_resume_stale'));
    const snapshot = buildHudSnapshot(root, SES);
    const logs = join(root, PATHS.LOGS_DIR);
    const logText = existsSync(logs)
      ? ['hooks.log', 'hook-failures.log']
          .map((name) => join(logs, name))
          .filter((path) => existsSync(path))
          .map((path) => readFileSync(path, 'utf8'))
          .join('\n')
      : '';
    for (const text of [
      readFileSync(hudUsageStopPath(root, SES), 'utf8'),
      JSON.stringify(snapshot),
      renderHudText(snapshot),
      logText,
    ]) {
      expect(text).not.toContain('secret-assistant-words');
      expect(text).not.toContain('secret-detail-words');
    }
    expect(Object.keys(snapshot.usage_stop ?? {}).sort()).toEqual([
      'auto_resume',
      'change',
      'error',
      'resets_at',
      'stage',
      'stopped_at',
    ]);
  });
});

describe('AC-34: duplicate and out-of-order events', () => {
  it('AC-34: a second StopFailure for the same stage keeps the first record', () => {
    const root = project();
    lane(root, { done: [], running: 'planning' });
    handleUsageHook(root, payload(), new Date('2026-11-30T10:00:00.000Z'));
    expect(handleUsageHook(root, payload(), new Date('2026-11-30T10:01:00.000Z'))).toEqual({
      action: 'not-recorded',
      detail: 'already-recorded',
    });
    expect(readUsageStopFile(root, SES).stop?.stopped_at).toBe('2026-11-30T10:00:00.000Z');
  });

  it('AC-34: a StopFailure older than the clearing never resurrects a cleared stop; one after the stage restarts records again', () => {
    const root = project();
    lane(root, { done: [], running: 'planning' });
    handleUsageHook(root, payload(), new Date('2026-11-30T10:00:00.000Z'));
    expect(
      handleUsageHook(
        root,
        notification('quota_auto_resume_fired'),
        new Date('2026-11-30T11:00:00.000Z'),
      ).action,
    ).toBe('continued');
    expect(readUsageStopFile(root, SES).stop).toBeNull();

    expect(handleUsageHook(root, payload(), new Date('2026-11-30T10:30:00.000Z'))).toEqual({
      action: 'not-recorded',
      detail: 'older-than-clear',
    });
    expect(buildHudSnapshot(root, SES).usage_stop).toBeUndefined();
    const restarted = new Date(Date.now() + 10 * 60_000);
    recordMarkedStage(root, {
      sessionId: SES,
      stage: 'planning',
      phase: 'start',
      now: () => restarted,
    });
    expect(handleUsageHook(root, payload(), new Date('2026-11-30T11:30:00.000Z')).action).toBe(
      'recorded',
    );
  });

  it('AC-34: a StopFailure delivered after the continue for the run it cleared is dropped whatever the hook clock says', () => {
    const root = project();
    lane(root, { done: [], running: 'planning' });
    handleUsageHook(root, payload(), new Date('2026-11-30T10:00:00.000Z'));
    expect(
      continueLane(root, {
        sessionId: SES,
        source: 'command',
        now: () => new Date('2026-11-30T11:00:00.000Z'),
      }).status,
    ).toBe('continued');

    for (const late of ['2026-11-30T11:00:00.001Z', '2026-11-30T13:00:00.000Z']) {
      expect(handleUsageHook(root, payload(), new Date(late))).toEqual({
        action: 'not-recorded',
        detail: 'older-than-clear',
      });
    }
    expect(readUsageStopFile(root, SES).stop).toBeNull();
    expect(readUsageStopFile(root, SES).continued?.stage_starts).toBe(1);
  });
});

describe('AC-36 AC-37 AC-40: the note names the stage, an absolute local time or none, and the action', () => {
  it('AC-36: with no reset time the note says so and still names the continue action, with no countdown', () => {
    const note = usageStopNote(stopOf(), localAt(12, 0));
    expect(note).toBe(`at review · ${RESET_NOT_REPORTED} · say "continue paqad"`);
    expect(note).not.toMatch(/\bin \d|\d+ ?(m|min|h)\b|left/u);
  });

  it('AC-37: a reset on another day shows the weekday and the local clock time, never a relative time', () => {
    const now = localAt(23, 0);
    const reset = localAt(9, 5, 2);
    const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][reset.getDay()];
    expect(formatResetTime(reset.toISOString(), now)).toBe(`${weekday} 09:05`);
    expect(formatResetTime(localAt(14, 5).toISOString(), localAt(12, 0))).toBe('14:05');
    expect(usageStopNote(stopOf({ resets_at: reset.toISOString() }), now)).toBe(
      `at review · can continue at ${weekday} 09:05 · say "continue paqad"`,
    );
  });

  it('AC-40: with the host auto-resume on the note says it continues on its own; stale or disabled falls back', () => {
    const now = localAt(12, 0);
    const resets = localAt(14, 5).toISOString();
    expect(usageStopNote(stopOf({ resets_at: resets, auto_resume: true }), now)).toBe(
      'at review · continues on its own at 14:05 · or say "continue paqad"',
    );
    expect(usageStopNote(stopOf({ resets_at: resets, auto_resume: false }), now)).toBe(
      'at review · can continue at 14:05 · say "continue paqad"',
    );
  });

  it.each(['quota_auto_resume_stale', 'quota_auto_resume_disabled'])(
    'AC-40: %s turns the auto-resume note off and keeps the stop and Resume showing',
    (type) => {
      const root = project();
      lane(root, { done: [], running: 'planning' });
      handleUsageHook(root, payload());
      expect(readUsageStopFile(root, SES).stop?.auto_resume).toBe(true);
      expect(handleUsageHook(root, notification(type)).action).toBe('auto-resume-off');
      const stop = readUsageStopFile(root, SES).stop;
      expect(stop?.auto_resume).toBe(false);
      const snapshot = parseSnapshot(JSON.stringify(buildHudSnapshot(root, SES)))!;
      const band = buildDesktopBand({
        snapshot,
        unbound: false,
        unavailable: false,
        now: Date.now(),
        turnStartedAt: null,
        visibility: { minimised: false, closed: false, hidden: false },
        menuOpen: false,
        columns: 93,
        maxRows: 12,
      });
      expect(band.kind === 'feature' && band.resume?.label).toBe('Resume');
    },
  );
});

function featureBand(root: string) {
  const snapshot = parseSnapshot(JSON.stringify(buildHudSnapshot(root, SES)))!;
  const band = buildDesktopBand({
    snapshot,
    unbound: false,
    unavailable: false,
    now: Date.now(),
    turnStartedAt: null,
    visibility: { minimised: false, closed: false, hidden: false },
    menuOpen: false,
    columns: 93,
    maxRows: 12,
  });
  return { snapshot, band };
}

(globalThis as { React?: unknown }).React = {
  createElement: (
    type: unknown,
    props: Record<string, unknown> | null,
    ...children: unknown[]
  ) => ({
    type,
    props: { ...(props ?? {}), children },
  }),
};

interface Drawn {
  type?: unknown;
  props?: Record<string, unknown> & { children?: unknown };
}

function findKey(node: unknown, key: string): Drawn | null {
  if (node === null || node === undefined || typeof node !== 'object') return null;
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findKey(child, key);
      if (found) return found;
    }
    return null;
  }
  const drawn = node as Drawn;
  if (drawn.props?.key === key) return drawn;
  return findKey(drawn.props?.children, key);
}

describe('AC-38 AC-39 AC-42: the band in the usage-limit state', () => {
  it('AC-38: the signal is caution with the headline Paused by usage limit and a dim note naming the stage', () => {
    const root = project();
    lane(root, { done: ['planning'], running: 'specification' });
    handleUsageHook(root, payload());
    const { snapshot, band } = featureBand(root);
    const view = buildBandView(snapshot, Date.now());
    expect(view.tone).toBe('warn');
    expect(view.state).toBe('Paused by usage limit');
    expect(view.headline).toBe('Paused by usage limit');
    expect(view.note).toContain('at specification');
    expect(band.kind).toBe('feature');
    if (band.kind !== 'feature') return;
    expect(band.headline.signal).toBe('caution');
    expect(band.headline.signal).not.toBe('fail');
    expect(band.headline.signal).not.toBe('attention');
    expect(band.headline.live).toBe(false);
  });

  it('AC-39: Resume only submits the continue prompt, like Commit, and starts no process', () => {
    const root = project();
    lane(root, { done: [], running: 'planning' });
    handleUsageHook(root, payload());
    const { band } = featureBand(root);
    if (band.kind !== 'feature') throw new Error('expected the feature card');
    const calls: string[] = [];
    const record =
      (name: string) =>
      (...args: unknown[]) => {
        calls.push(`${name}:${args.join(',')}`);
      };
    const actions = {
      ledger: record('ledger'),
      flags: record('flags'),
      minimise: record('minimise'),
      expand: record('expand'),
      close: record('close'),
      closeNow: record('closeNow'),
      hideAlways: record('hideAlways'),
      cancel: record('cancel'),
      show: record('show'),
      signoff: record('signoff'),
      journey: record('journey'),
    };
    const ui = new Proxy({}, { get: (_target, name) => String(name) }) as never;
    const button = findKey(drawDesktopBand(ui, band, 0, actions), 'paqad-usage-resume');
    expect(button?.type).toBe('Button');
    expect(button?.props?.bordered).toBe(true);
    (button?.props?.onPress as () => void)();
    expect(calls).toEqual(['journey:Resume,continue paqad']);
  });

  it('AC-42: the alt text says the whole sentence and the Resume button has an accessible name', () => {
    const root = project();
    lane(root, { done: [], running: 'planning' });
    handleUsageHook(root, payload());
    const { band } = featureBand(root);
    if (band.kind !== 'feature') throw new Error('expected the feature card');
    expect(band.headlineAlt).toBe(
      `Paused by usage limit at planning · ${RESET_NOT_REPORTED} · say "continue paqad".`,
    );
    expect(band.resume).toEqual({ label: 'Resume', prompt: 'continue paqad' });
  });

  it('AC-38: with hud.band off, status and the next session start print the same sentence', () => {
    const root = project();
    lane(root, { done: [], running: 'planning' });
    handleUsageHook(root, payload());
    const sentence = `Paused by usage limit at planning · ${RESET_NOT_REPORTED} · say "continue paqad"`;
    expect(renderHudText(buildHudSnapshot(root, SES)).split('\n')[0]).toBe(`paqad · ${sentence}`);
    expect(usageStopSessionStartText(root)).toBe(
      `[paqad] ${sentence}, or run \`paqad-ai resume --continue\`.`,
    );
  });
});

describe('RES-4 RES-6: the hooks are wired for Claude Code only, from the shared map', () => {
  it('AC-27: Claude Code renders StopFailure on rate_limit and Notification on the auto-resume matchers', () => {
    const env = { PAQAD_FRAMEWORK_HOME: '/fake/home' };
    for (const chain of [buildHostHookChain('claude-code', env), buildPluginHookChain(env)]) {
      const stop = chain.filter((hook) => hook.nativeEvent === 'StopFailure');
      const note = chain.filter((hook) => hook.nativeEvent === 'Notification');
      expect(stop.map((hook) => [hook.matcher, hook.onFailure, hook.timeout])).toEqual([
        [PAQAD_USAGE_LIMIT_MATCHER, undefined, 10],
      ]);
      expect(note.map((hook) => hook.matcher)).toEqual([PAQAD_AUTO_RESUME_MATCHER]);
      expect(
        [...stop, ...note].every((hook) => hook.command.includes('usage-limit-stop.mjs')),
      ).toBe(true);
    }
  });

  it('AC-41: Codex has no documented usage-limit hook, so neither event is rendered there', () => {
    const env = { PAQAD_FRAMEWORK_HOME: '/fake/home' };
    expect(NATIVE_HOOK_EVENTS['codex-cli']!.nativeEvent['stop-failure']).toBeUndefined();
    for (const chain of [buildHostHookChain('codex-cli', env), buildCodexPluginHookChain(env)]) {
      expect(chain.some((hook) => hook.command.includes('usage-limit-stop'))).toBe(false);
    }
  });
});

describe('RES-5: the continue prompt path', () => {
  it('AC-29: "continue paqad" injects the continue context once; a second one says already resumed', () => {
    const root = project();
    lane(root, { done: ['planning'], running: 'specification' });
    handleUsageHook(root, payload());
    expect(isContinuePrompt('Continue paqad.')).toBe(true);
    expect(isContinuePrompt('continue paqad onboarding')).toBe(false);
    expect(promptContinueContext(root, SES, 'please fix the bug')).toBeNull();
    const first = promptContinueContext(root, SES, 'continue paqad');
    expect(first).toContain('restart specification');
    expect(first).toContain('specification.json');
    expect(promptContinueContext(root, SES, 'continue paqad')).toContain('already resumed');
  });

  it('AC-29 AC-30: the host auto-resume claims the continue and the next prompt carries its context', () => {
    const root = project();
    lane(root, { done: [], running: 'planning' });
    handleUsageHook(root, payload());
    expect(handleUsageHook(root, notification('quota_auto_resume_fired')).action).toBe('continued');
    const injected = promptContinueContext(root, SES, 'Usage limit reset · Continuing');
    expect(injected).toContain('restart planning');
    expect(promptContinueContext(root, SES, 'anything else')).toBeNull();
    expect(continueLane(root, { sessionId: SES, source: 'command' }).status).toBe(
      'already-resumed',
    );
  });
});
