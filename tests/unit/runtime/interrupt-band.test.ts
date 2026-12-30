import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Ajv } from 'ajv';
import { afterEach, describe, expect, it } from 'vitest';

import { PATHS } from '@/core/constants/paths.js';
import { openFeatureChange } from '@/feature-evidence/stage-ledger.js';
import { buildHudSnapshot, computeHudHeadline } from '@/hud/snapshot.js';
import { writeWorkflowState } from '@/pipeline/workflow-state.js';
import { persistLedgerSessionId } from '@/rag-ledger/session.js';
import { recordMarkedStage } from '@/stage-evidence/live-writer.js';
import { handleUsageHook, promptContinueContext } from '@/stage-evidence/usage-stop.js';

import { layoutBand } from '../../../runtime/claude-plugin/mod/band.ts';
import { bandIsLive, buildDesktopBand } from '../../../runtime/claude-plugin/mod/desktop-view.ts';
import { IDLE_LIVE, type LiveState } from '../../../runtime/claude-plugin/mod/live.ts';
import { buildBandView, parseSnapshot } from '../../../runtime/claude-plugin/mod/model.ts';
import { miniStages, strip as drawStrip } from '../../../runtime/claude-plugin/mod/strip.ts';
import { minimisedLine } from '../../../runtime/claude-plugin/mod/visibility.ts';
import { removeTempProject } from './temp-project.js';

const SES = 'ses-interrupt-band';
const NOTE = 'at specification · say "continue paqad"';
const SCHEMAS = join(process.cwd(), 'runtime/schemas/read-surface');
const roots: string[] = [];
const at = (minutes: number) => new Date(Date.now() + minutes * 60_000);
const readJson = (path: string) => JSON.parse(readFileSync(path, 'utf8'));

afterEach(() => {
  while (roots.length > 0) removeTempProject(roots.pop()!);
});

const CAUSES = {
  interrupt: { hook_event_name: 'Interrupt', source: 'user', reason: 'stop' },
  usage_limit: { hook_event_name: 'StopFailure', error: 'rate_limit' },
} as const;
type Cause = keyof typeof CAUSES;
const WORD: Record<Cause, string> = {
  interrupt: 'Interrupted',
  usage_limit: 'Paused by usage limit',
};

function stopped(cause: Cause): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'paqad-interrupt-band-')));
  roots.push(root);
  mkdirSync(join(root, '.paqad'), { recursive: true });
  writeFileSync(join(root, PATHS.FRAMEWORK_PATH), '~/.paqad-ai/current\n');
  openFeatureChange(root, SES, {
    adapter: 'claude-code',
    title: 'ORD-9 interrupt band',
    issue: 'ORD-9',
    lane: 'full',
  });
  persistLedgerSessionId(root, SES);
  writeWorkflowState(root, SES, {
    active: { workflow: 'feature-development', lane: 'full', reason: 'a full change' },
    paused: [],
  });
  recordMarkedStage(root, { sessionId: SES, stage: 'planning', phase: 'start' });
  recordMarkedStage(root, { sessionId: SES, stage: 'planning', phase: 'end' });
  recordMarkedStage(root, { sessionId: SES, stage: 'specification', phase: 'start' });
  const raw = JSON.stringify({ session_id: SES, ...CAUSES[cause] });
  expect(handleUsageHook(root, raw, at(1)).action).toBe('recorded');
  return root;
}

type Parsed = NonNullable<ReturnType<typeof parseSnapshot>>;

const parsed = (snapshot: unknown): Parsed => parseSnapshot(JSON.stringify(snapshot))!;

function card(snapshot: Parsed, live: LiveState = IDLE_LIVE, minimised = false) {
  const band = buildDesktopBand({
    snapshot,
    unbound: false,
    unavailable: false,
    now: Date.now(),
    turnStartedAt: null,
    live,
    visibility: { minimised, closed: false, hidden: false },
    menuOpen: false,
    columns: 93,
    maxRows: 12,
  });
  if (band.kind !== 'feature') throw new Error(`expected the feature card, got ${band.kind}`);
  return band;
}

const rowText = (row: ReadonlyArray<{ text: string }>) => row.map((part) => part.text).join('');

function terminalMinimised(snapshot: Parsed, live: LiveState = IDLE_LIVE) {
  return minimisedLine(snapshot, buildBandView(snapshot, Date.now(), live), 120, Date.now(), live);
}

const terminalCard = (snapshot: Parsed, live: LiveState = IDLE_LIVE) =>
  JSON.stringify(
    layoutBand(snapshot, { columns: 120, maxRows: 14 }, { now: Date.now(), live } as never),
  );

const specMark = (band: ReturnType<typeof card>) =>
  band.strip.stages.find((mark) => mark.label === 'Spec')?.state;

const QUESTION: LiveState = { ...IDLE_LIVE, waitingOn: 'question', waitingToolUseId: 'tu_1' };
const SUBAGENT: LiveState = {
  ...IDLE_LIVE,
  agents: {
    running: [{ id: 'a1', status: 'running', description: 'Read the docs' }],
    finished: 0,
    lines: [],
  },
} as unknown as LiveState;

function withDecision(snapshot: Parsed): Parsed {
  return {
    ...snapshot,
    headline: {
      text: 'Waiting for your answer',
      word: 'Waiting for your answer',
      tone: 'needs-you',
      row: 6,
    },
    decisions: { ...snapshot.decisions, pending: [{ id: 'D-1', title: 'Keep it?' }] },
  } as unknown as Parsed;
}

describe('the band for an interrupted stage', () => {
  it('AC-44: the Desktop card shows the word, the note and the caution signal, with no clock and no motion', () => {
    const band = card(parsed(buildHudSnapshot(stopped('interrupt'), SES)));
    expect(band.headline).toMatchObject({
      text: 'Interrupted',
      note: NOTE,
      signal: 'caution',
      clock: null,
      live: false,
    });
    expect(bandIsLive(band)).toBe(false);
  });

  it('AC-45: the terminal card header has the word in the warn tone and the note dim', () => {
    const snapshot = parsed(buildHudSnapshot(stopped('interrupt'), SES));
    const layout = layoutBand(snapshot, { columns: 120, maxRows: 14 }, {
      now: Date.now(),
    } as never);
    const segments: Array<{ text: string; tone?: string; dim?: boolean }> = [];
    const walk = (node: unknown): void => {
      if (Array.isArray(node)) node.forEach(walk);
      else if (node && typeof node === 'object') {
        if (typeof (node as { text?: unknown }).text === 'string') segments.push(node as never);
        Object.values(node).forEach(walk);
      }
    };
    walk(layout);
    expect(segments.find((part) => part.text.includes('Interrupted'))?.tone).toBe('warn');
    expect(segments.find((part) => part.text.includes(NOTE))?.dim).toBe(true);
  });

  it('AC-46: the alt text says the whole sentence and Resume submits the continue prompt', () => {
    const band = card(parsed(buildHudSnapshot(stopped('interrupt'), SES)));
    expect(band.headlineAlt).toBe(`Interrupted ${NOTE}.`);
    expect(band.resume).toEqual({ label: 'Resume', prompt: 'continue paqad' });
  });

  it('AC-49: no band text says usage limit, a reset time or auto-resume', () => {
    const snapshot = parsed(buildHudSnapshot(stopped('interrupt'), SES));
    const band = card(snapshot);
    for (const text of [
      JSON.stringify(band),
      JSON.stringify(buildBandView(snapshot, Date.now())),
      rowText(terminalMinimised(snapshot)),
    ]) {
      expect(text).toContain('Interrupted');
      expect(text).not.toMatch(/usage limit|reset time not reported|continues on its own/i);
    }
  });

  it('AC-50: after the next prompt the headline, the note and the button are gone with no confirmation', () => {
    const root = stopped('interrupt');
    promptContinueContext(root, SES, 'use the short name', at(2));
    const snapshot = parsed(buildHudSnapshot(root, SES));
    const band = card(snapshot);
    expect(snapshot.interrupt).toBeUndefined();
    expect(band.resume).toBeNull();
    expect(band.headline.row).toBe(15);
    expect(JSON.stringify(band)).not.toMatch(/interrupt|cleared/i);
  });
});

describe.each(Object.keys(CAUSES) as Cause[])(
  'the drawn row decides what the stop shows: %s',
  (cause) => {
    const snapshotOf = () => parsed(buildHudSnapshot(stopped(cause), SES));

    it('AC-47: with a question, a decision or a subagent drawn there is no Resume and the words are those of that row', () => {
      const snapshot = snapshotOf();
      const cases: Array<[string, Parsed, LiveState, number, string, string]> = [
        ['question', snapshot, QUESTION, 3, 'Waiting for your answer', 'Waiting for your answer'],
        [
          'decision',
          withDecision(snapshot),
          IDLE_LIVE,
          6,
          'Waiting for your answer',
          'Waiting for your answer',
        ],
        ['subagent', snapshot, SUBAGENT, 7, 'Subagent: Read the docs', 'Working'],
      ];
      for (const [name, shown, live, row, text, word] of cases) {
        const band = card(shown, live);
        expect(band.resume, name).toBeNull();
        expect(band.headline.row, name).toBe(row);
        expect(band.headline.text, name).toBe(text);
        expect(band.headlineAlt, name).toBe(`${text}.`);
        const line = rowText(terminalMinimised(shown, live));
        expect(line, name).toContain(word);
        expect(line, name).not.toContain(WORD[cause]);
        expect(card(shown, live, true).minimised.text, name).not.toContain(WORD[cause]);
      }
    });

    it('AC-48: with row 8 drawn both minimised rows say the headline word with no note', () => {
      const snapshot = snapshotOf();
      const minimised = card(snapshot, IDLE_LIVE, true);
      expect(minimised.mode).toBe('minimised');
      expect(minimised.minimised).toMatchObject({
        text: WORD[cause],
        light: 'caution',
        live: false,
      });
      const line = terminalMinimised(snapshot);
      const word = line.find((part) => part.text.trim() === WORD[cause]);
      expect(word?.tone).toBe('warn');
      expect(rowText(line)).not.toContain('continue paqad');
    });

    it('AC-44: with row 8 drawn the open stage is static caution in the strip and the mini stages', () => {
      const band = card(snapshotOf());
      expect(specMark(band)).toBe('stopped');
      expect(band.strip.stageValue).toBe('Spec · paused');
      expect(band.alt).toContain('Stage Spec · paused.');
      expect(band.stripAlts.stage).toContain('Stage Spec · paused.');
      expect(band.minimised.stages).toEqual(band.strip.stages.map((mark) => mark.state));
      const strip = drawStrip(band.strip).source;
      expect(strip).toMatch(/<text class="lbl caut cur"[^>]*>Spec</);
      for (const drawn of [strip, miniStages(band.minimised.stages)]) {
        expect(drawn).toContain('<rect class="cau"');
        expect(drawn).not.toMatch(/class="[^"]*\b(pulse|motion|acc|att)\b/);
      }
    });

    it('AC-44: a design sent back for changes does not restart the motion while row 8 is drawn', () => {
      const signoff = { state: 'changes_requested', ref: 'ORD-9', posted_at: null };
      const band = card({ ...snapshotOf(), signoff } as unknown as Parsed);
      expect(specMark(band)).toBe('stopped');
      expect(band.strip.stages.map((mark) => mark.state)).not.toContain('run');
    });

    it('AC-44: with row 8 drawn the terminal says the stage is paused and runs no clock', () => {
      const snapshot = snapshotOf();
      for (const text of [terminalCard(snapshot), rowText(terminalMinimised(snapshot))]) {
        expect(text).toContain('Spec · paused');
        expect(text).not.toMatch(/Spec · \d/);
      }
    });

    it('AC-47: with a question, a decision or a subagent drawn the stage is not shown as stopped', () => {
      const snapshot = snapshotOf();
      const cases: Array<[Parsed, LiveState, string, RegExp]> = [
        [snapshot, QUESTION, 'paused', /Spec · \d/],
        [withDecision(snapshot), IDLE_LIVE, 'paused', /Spec · paused for you/],
        [snapshot, SUBAGENT, 'run', /Spec · \d/],
      ];
      for (const [shown, live, state, status] of cases) {
        expect(specMark(card(shown, live))).toBe(state);
        expect(terminalCard(shown, live)).toMatch(status);
        expect(rowText(terminalMinimised(shown, live))).toMatch(status);
      }
    });
  },
);

describe('the snapshot of an interrupted stage', () => {
  it('AC-52: the field, the headline and the committed schema agree, and a usage limit keeps its own keys', () => {
    const validate = new Ajv({ strict: false }).compile(
      readJson(join(SCHEMAS, 'hud-snapshot.schema.json')),
    );
    const sample = readJson(join(SCHEMAS, 'samples/hud-snapshot.pass.json'));
    expect(validate(sample), JSON.stringify(validate.errors)).toBe(true);
    expect(sample).not.toHaveProperty('usage_stop');
    expect(Object.keys(sample.interrupt).sort()).toEqual(['change', 'stage', 'stopped_at']);

    const interrupt = JSON.parse(JSON.stringify(buildHudSnapshot(stopped('interrupt'), SES)));
    expect(validate(interrupt), JSON.stringify(validate.errors)).toBe(true);
    expect(interrupt.schema).toBe('paqad.hud/3');
    expect(interrupt).not.toHaveProperty('usage_stop');
    expect(Object.keys(interrupt.interrupt).sort()).toEqual(['change', 'stage', 'stopped_at']);
    expect(validate({ ...interrupt, interrupt: { stage: 'planning' } })).toBe(false);

    const limit = JSON.parse(JSON.stringify(buildHudSnapshot(stopped('usage_limit'), SES)));
    expect(validate(limit), JSON.stringify(validate.errors)).toBe(true);
    expect(limit).not.toHaveProperty('interrupt');
    expect(Object.keys(limit.usage_stop).sort()).toEqual([
      'auto_resume',
      'change',
      'error',
      'resets_at',
      'stage',
      'stopped_at',
    ]);
  });

  it('AC-53: a reader that knows only usage_stop shows the snapshot headline with no Resume, and no field shows no interrupt', () => {
    const snapshot = buildHudSnapshot(stopped('interrupt'), SES);
    const older = parsed({ ...snapshot, interrupt: undefined });
    const band = card(older);
    expect(older.usage_stop).toBeUndefined();
    expect(band.headline.text).toBe('Interrupted');
    expect(band.resume).toBeNull();
    for (const broken of [null, 'x', [], {}, { change: 'C', stage: 4, stopped_at: 'x' }]) {
      expect(parsed({ ...snapshot, interrupt: broken }).interrupt).toBeUndefined();
    }
  });

  it('AC-47: a pending decision leads over an interrupt in the headline itself', () => {
    const input = {
      route: 'feature-development',
      active: true,
      stages: [],
      verdict: null,
      flags: [],
      paused: 0,
      usageStop: {
        cause: 'interrupt' as const,
        change: 'C',
        stage: 'planning',
        stopped_at: at(0).toISOString(),
      },
    };
    expect(computeHudHeadline({ ...input, pendingDecisions: 1 }).row).toBe(6);
    expect(computeHudHeadline({ ...input, pendingDecisions: 0 })).toMatchObject({
      row: 8,
      tone: 'warn',
      text: 'Interrupted',
      word: 'Interrupted',
    });
  });
});
