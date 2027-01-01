import { describe, expect, it } from 'vitest';

import {
  cardRows,
  differingLenses,
  presentFixed,
  presentRated,
  recommendationState,
  shownTextProblems,
  tableRows,
  type PresentPacket,
} from '@/decisions/scoring/present.js';
import { scoreOption } from '@/decisions/scoring/score.js';

import { allLenses, lensRating } from './fixtures.js';

const strong = () => scoreOption(allLenses(), 'yes');
const weak = () =>
  scoreOption(
    allLenses({ 5: { answers: ['no', 'no', 'yes', 'yes', 'yes'], short: 'Adds a model call' } }),
    'yes',
  );
const withNotApplicable = () =>
  scoreOption(
    [
      ...allLenses().filter((entry) => entry.lens !== 4),
      lensRating(4, 'all-yes', { applicable: false }),
    ],
    'yes',
  );

function packet(extra: Partial<PresentPacket> = {}): PresentPacket {
  return {
    title: 'Where do results live?',
    options: [
      { option_key: 'a', label: 'In the review file' },
      { option_key: 'b', label: 'In the ledger' },
    ],
    recommendation: 'b',
    scores: { a: weak(), b: strong() },
    ...extra,
  } as PresentPacket;
}

describe('AC-1 AC-3 the presented question in every state it can be in', () => {
  it('puts the recommended option first and tags it with the display name', () => {
    const shown = presentRated(packet(), { displayName: 'Ada' })!;
    expect(shown.options.map((entry) => entry.option_key)).toEqual(['b', 'a']);
    expect(shown.options[0].name).toMatch(/Recommended by Ada/);
    expect(shown.header).toMatch(/rated these on 13 points\. They differ on 1\./);
    expect(shown.table).toHaveLength(4);
  });

  it('says best of these only after the retries are spent, and counts retries in the header', () => {
    const lowBoth = { a: weak(), b: weak() };
    const open = packet({ scores: lowBoth, retries: { count: 1 } as never });
    expect(recommendationState(open)).toBe('none');
    expect(presentRated(open, { displayName: 'Ada' })!.header).toMatch(/after 1 retries/);
    const spent = packet({ scores: lowBoth, retries: { count: 3 } as never });
    expect(recommendationState(spent)).toBe('best');
    expect(presentRated(spent, { displayName: 'Ada' })!.options[0].name).toMatch(/best of these/);
    expect(recommendationState(packet({ recommendation: undefined }))).toBe('none');
    expect(recommendationState(packet({ recommendation: 'zzz' }))).toBe('none');
  });

  it('leaves an option with no score without a line, and returns null with no scores', () => {
    const missing = packet({ scores: { b: strong() } });
    const shown = presentRated(missing, { displayName: 'Ada' })!;
    expect(shown.options.find((entry) => entry.option_key === 'a')!.line).toBeUndefined();
    expect(shown.table[3]).toMatch(/^\| In the review file \|/);
    expect(presentRated(packet({ scores: undefined }))).toBeNull();
  });

  it('reads a lens that does not apply in the card and when finding differences', () => {
    const scores = { a: withNotApplicable(), b: strong() };
    expect(differingLenses(scores)).toEqual([4]);
    const rows = cardRows(packet({ scores }), [4]);
    expect(rows[0]).toMatch(/not applicable/);
    expect(rows[0]).toMatch(/5\/5/);
    const spreadFirst = cardRows(packet({ scores: { a: weak(), b: strong() } }), [1, 5]);
    expect(spreadFirst[0]).toMatch(/^[^:]+: In the review file [1-4]\/5 \| In the ledger 5\/5/);
  });

  it('shows the older question field, and the fixed note only under auto', () => {
    const old = {
      options: packet().options,
      recommendation: 'a',
      question: 'Old question?',
    } as PresentPacket;
    expect(presentFixed(old, { auto: true })).toMatchObject({
      question: 'Old question?',
      note: 'Fixed rule, not rated',
    });
    expect(presentFixed(old).note).toBeUndefined();
    expect(
      presentFixed({ ...old, recommendation: undefined }, { auto: true }).note,
    ).toBeUndefined();
    expect(shownTextProblems(old)).toEqual([]);
    const long = {
      ...old,
      question: 'q'.repeat(90),
      options: [{ option_key: 'a', label: 'l'.repeat(60) }],
    };
    expect(shownTextProblems(long as PresentPacket)).toHaveLength(2);
    expect(
      presentRated({ ...packet(), title: undefined, question: 'Old?' } as PresentPacket)!.question,
    ).toBe('Old?');
    expect(
      presentRated({ ...packet(), title: undefined, question: undefined } as PresentPacket)!
        .question,
    ).toBe('');
  });

  it('splits a line into stars and weak point for the table, and handles an empty line', () => {
    const rows = tableRows([
      { option_key: 'a', name: 'A | B', line: '\u2605\u2605\u2605\u2606\u2606 Slow | risky' },
      { option_key: 'b', name: 'C' },
    ]);
    expect(rows[2]).toContain('A / B');
    expect(rows[2]).toContain('Slow / risky');
    expect(rows[3]).toBe('| C |  |  |');
  });
});
