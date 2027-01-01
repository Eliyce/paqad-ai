import { describe, expect, it } from 'vitest';

import { READABLE_LENSES } from '../../../../src/decisions/scoring/lenses.ts';
import { lensScoreFor, scoreOption } from '../../../../src/decisions/scoring/score.ts';
import { runPaqadCommand } from '../../../../runtime/claude-plugin/mod/commands.ts';
import { DECISION_LENSES } from '../../../../runtime/claude-plugin/mod/decision-lenses.ts';
import {
  CANNOT_READ,
  DECISIONS_EMPTY,
  NOT_MATCHING,
  decisionLines,
  decisionsView,
  openedDecision,
} from '../../../../runtime/claude-plugin/mod/decisions-tab.ts';
import {
  buildDesktopLedger,
  ledgerTabs,
  recordView,
} from '../../../../runtime/claude-plugin/mod/desktop-view.ts';
import { parseSnapshot } from '../../../../runtime/claude-plugin/mod/model.ts';
import { buildPaneView, PANE_TABS } from '../../../../runtime/claude-plugin/mod/pane.ts';
import { stars, starsAlt } from '../../../../runtime/claude-plugin/mod/strip.ts';
import { linesText } from '../../../../runtime/claude-plugin/mod/tabs.ts';
import {
  FULL_ORD_501,
  NOW,
  fileText,
} from '../../../../runtime/claude-plugin/mod/test/fixtures.ts';
import type { PaqadHudSnapshot } from '../../../../runtime/claude-plugin/mod/types/index.d.ts';
import { allLenses } from '../../decisions/scoring/fixtures.ts';

type Raw = Record<string, unknown>;

const decided = (index: number, extra: Raw = {}): Raw => ({
  id: `D-${index}`,
  question: `Question ${index}?`,
  chosen: 'In the review file',
  who: 'human',
  at: `2026-02-01T00:${String(index % 60).padStart(2, '0')}:00.000Z`,
  lowest: 4,
  score_state: 'rated',
  review: null,
  file: `D-${index}.json`,
  readable: true,
  ...extra,
});

const waiting = (id: string, extra: Raw = {}): Raw => ({
  id,
  category: 'ux-pattern',
  question: `Waiting ${id}?`,
  at: '2026-01-01T00:00:00.000Z',
  file: `${id}.json`,
  lowest: 3,
  score_state: 'rated',
  waits: null,
  readable: true,
  ...extra,
});

function withDecisions(decisions: Raw): PaqadHudSnapshot {
  return parseSnapshot(fileText({ ...FULL_ORD_501, decisions }))!;
}

describe('AC-16 the Decisions tab lists waiting first and shows ten decided rows', () => {
  const rows = Array.from({ length: 66 }, (_, index) => decided(index));
  const snapshot = withDecisions({
    pending: [waiting('D-W1'), waiting('D-W2')],
    resolved: 66,
    resolved_rows: rows,
    elsewhere: 2,
  });

  it('opens with 10 decided rows and Show all 66, then shows them all', () => {
    const view = decisionsView(snapshot, false);
    expect(view.decided).toHaveLength(10);
    expect(view.showAll).toBe('Show all 66');
    expect(view.waiting.map((row) => row.id)).toEqual(['D-W1', 'D-W2']);
    expect(view.waiting.every((row) => row.right === 'Waiting')).toBe(true);
    expect(view.elsewhere).toBe('Waiting in other changes: 2');
    const all = decisionsView(snapshot, true);
    expect(all.decided).toHaveLength(66);
    expect(all.showAll).toBeNull();
  });

  it('says there are none for an empty change and hides the other-changes line', () => {
    const empty = decisionsView(
      withDecisions({ pending: [], resolved: 0, resolved_rows: [], elsewhere: 0 }),
      false,
    );
    expect(empty.empty).toBe(DECISIONS_EMPTY);
    expect(empty.elsewhere).toBeNull();
  });

  it('names why a waiting question waits in auto mode', () => {
    const view = decisionsView(
      withDecisions({
        pending: [waiting('D-S', { waits: 'sensitive' }), waiting('D-L', { waits: 'below_bar' })],
        resolved: 0,
        resolved_rows: [],
        elsewhere: 0,
      }),
      false,
    );
    expect(view.waiting[0]?.note).toContain('Sensitive');
    expect(view.waiting[1]?.note).toContain('below 4 stars after 3 retries');
  });

  it('lists the terminal rows as text with 4/5 and every resolved row in the command', () => {
    const text = linesText(decisionLines(snapshot));
    expect(text).toContain('4/5');
    expect(text).toContain('Show all 66');
    const reply = runPaqadCommand({
      args: 'decisions',
      standDown: null,
      snapshot,
      now: NOW,
    } as never).text;
    expect(reply).toContain('Decided (66)');
    expect(reply).toContain('D-65');
    expect(reply).toContain('4/5');
  });

  it('the Dec tab is last and the terminal pane lists the rows', () => {
    expect(PANE_TABS.at(-1)).toEqual({ id: 'decisions', label: 'Decisions', short: 'Dec' });
    const view = buildPaneView(snapshot, 'decisions', { now: NOW });
    expect(linesText(view.rows)).toContain('Waiting for you');
  });
});

describe('AC-17 a stored score that does not match its answers shows no stars', () => {
  it('says so on the row and in the opened decision', () => {
    const snapshot = withDecisions({
      pending: [],
      resolved: 1,
      resolved_rows: [decided(1, { lowest: null, score_state: 'mismatch' })],
      elsewhere: 0,
    });
    const row = decisionsView(snapshot, false).decided[0]!;
    expect(row.stars).toBeNull();
    expect(row.note).toContain(NOT_MATCHING);
    const packet = JSON.stringify({
      chosen: 'a',
      options: [{ option_key: 'a', label: 'A' }],
      scores: { a: scoreOption(allLenses(), 'yes') },
    });
    const opened = openedDecision(packet, { id: 'D-1', who: 'human', review: null }, 'mismatch');
    expect(opened.mismatch).toBe(true);
    expect(opened.stars).toBeNull();
    expect(opened.options.every((option) => option.stars === null)).toBe(true);
  });

  it('keeps an unreadable packet as its id and Cannot be read', () => {
    const snapshot = withDecisions({
      pending: [],
      resolved: 1,
      resolved_rows: [decided(9, { readable: false, question: '' })],
      elsewhere: 0,
    });
    const row = decisionsView(snapshot, false).decided[0]!;
    expect(row).toMatchObject({ question: 'D-9', note: CANNOT_READ });
    expect(
      openedDecision(null, { id: 'D-9', who: 'human', review: null }, 'unrated').readable,
    ).toBe(false);
  });
});

describe('AC-18 six tabs fit with the High Table label cut to Table', () => {
  it('uses Table and keeps Decisions last when the table sat', () => {
    const tabs = ledgerTabs(parseSnapshot(fileText(FULL_ORD_501))!, 'trust');
    const labels = tabs.map((tab) => tab.label);
    expect(labels).toHaveLength(6);
    expect(labels[1]).toBe('Table');
    expect(labels.at(-1)).toBe('Decisions');
    expect(new Set(tabs.map((tab) => tab.width))).toEqual(new Set(['16%']));
  });
});

describe('the opened decision reads only its packet', () => {
  const weak = scoreOption(
    allLenses({ 5: { answers: ['no', 'no', 'yes', 'yes', 'yes'], reason: 'Adds a model call' } }),
    'yes',
  );
  const strong = scoreOption(allLenses(), 'yes');
  const packet = JSON.stringify({
    chosen: 'a',
    options: [
      { option_key: 'a', label: 'In the review file' },
      { option_key: 'b', label: 'In the packet' },
    ],
    scores: { a: weak, b: strong },
    retries: { count: 2 },
    assumptions: ['One reviewer at a time'],
    undo_class: { class: 'easy', rule: 'Revert the one file' },
  });

  it('shows the lowest lens, the counts, retries, reasons lowest first and the way back', () => {
    const opened = openedDecision(
      packet,
      { id: 'D-1', who: 'ai', review: 'not reviewed' },
      'rated',
    );
    expect(opened.headline).toBe('Lowest of 13 scores: 3 of 5');
    expect(opened.counts).toBe('12 at 5, 0 at 4, 0 do not apply');
    expect(opened.retries).toBe('Retries: 2');
    expect(opened.who).toContain('(AI)');
    expect(opened.review).toBe('Not reviewed by a person yet');
    expect(opened.reasons[0]).toMatchObject({ lens: 5, stars: 3, reason: 'Adds a model call' });
    expect(opened.reasons[0]?.missed).toBeTruthy();
    expect(opened.options.map((option) => [option.key, option.chosen, option.stars])).toEqual([
      ['a', true, 3],
      ['b', false, 5],
    ]);
    expect(opened.assumptions).toEqual(['One reviewer at a time']);
    expect(opened.wayBack).toBe('easy: Revert the one file');
    expect(opened.overrule).toContain('D-1');
  });

  it('puts no Overrule on a person answer and invents nothing for an old packet', () => {
    const person = openedDecision(packet, { id: 'D-1', who: 'human', review: null }, 'rated');
    expect(person.overrule).toBeNull();
    const old = openedDecision(
      JSON.stringify({ chosen: 'a', options: [], rationale: 'Chief decided' }),
      { id: 'D-2', who: 'recorded', review: null },
      'unrated',
    );
    expect(old.stars).toBeNull();
    expect(old.reasons).toEqual([]);
    expect(old.noScores).toBe('Chief decided');
    expect(old.who).toBe('Recorded as human');
  });

  it('says No reason recorded for a lens with none', () => {
    const bare = {
      ...weak,
      lenses: weak.lenses.map((entry) => ({ ...entry, reason: '' })),
    };
    const opened = openedDecision(
      JSON.stringify({ chosen: 'a', options: [], scores: { a: bare } }),
      { id: 'D-3', who: 'human', review: null },
      'rated',
    );
    expect(opened.reasons.every((entry) => entry.reason === 'No reason recorded')).toBe(true);
  });

  it('keeps the lens words in step with the scoring lenses', () => {
    expect(Object.keys(DECISION_LENSES)).toHaveLength(READABLE_LENSES.length);
    for (const lens of READABLE_LENSES) {
      expect(DECISION_LENSES[lens.number]?.name).toBe(lens.name);
      for (const check of lens.checks) {
        expect(DECISION_LENSES[lens.number]?.checks[check.id]).toBe(check.text);
      }
    }
    expect(lensScoreFor(READABLE_LENSES[0]!, ['yes', 'yes', 'yes', 'yes', 'yes'])).toBe(5);
  });
});

describe('stars are one plain picture with alt text and the lowest lens', () => {
  it('draws five shapes, fills the score and says it in words', () => {
    const source = stars(4);
    expect(source.match(/<polygon/g)).toHaveLength(5);
    expect(source.match(/class="ink"/g)).toHaveLength(4);
    expect(source).not.toMatch(/F90093|F37748/i);
    expect(starsAlt(4)).toBe('4 out of 5');
  });
});

describe('the Record tab says who decided', () => {
  it('reads AI decided for AI answers and answered for the rest', () => {
    const snapshot = parseSnapshot(
      fileText({
        ...FULL_ORD_501,
        timeline: [
          {
            at: '2026-10-18T09:10:00.000Z',
            kind: 'decision_answered',
            stage: null,
            note: null,
            decision: 'D-7',
            agent: 'ai',
          },
          {
            at: '2026-10-18T09:11:00.000Z',
            kind: 'decision_answered',
            stage: null,
            note: null,
            decision: 'D-8',
          },
        ],
      }),
    )!;
    const texts = recordView(snapshot).rows.map((row) => row.text);
    expect(texts).toContain('AI decided D-7');
    expect(texts).toContain('D-8 answered');
    expect(texts.join(' ')).not.toContain('You answered');
  });
});

describe('the Desktop ledger carries the decisions view', () => {
  it('builds the opened decision for the picked row only', () => {
    const snapshot = withDecisions({
      pending: [],
      resolved: 1,
      resolved_rows: [decided(1, { who: 'ai', review: 'not reviewed' })],
      elsewhere: 0,
    });
    const ledger = buildDesktopLedger({
      snapshot,
      unbound: false,
      unavailable: false,
      tab: 'decisions',
      now: NOW,
      specText: null,
      openedDecision: { id: 'D-1', text: null },
    });
    expect(ledger.kind).toBe('feature');
    if (ledger.kind === 'feature') {
      expect(ledger.shown).toBe('decisions');
      expect(ledger.opened?.readable).toBe(false);
      expect(ledger.decisions.decided).toHaveLength(1);
    }
  });
});
