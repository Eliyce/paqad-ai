import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createPendingDecision, readPendingContractPacket } from '@/decisions/authoring.js';
import { checkDecision, formatCreateOutput } from '@/decisions/earlier-answers.js';
import {
  differingLenses,
  presentFixed,
  presentRated,
  recommendationState,
  shownTextProblems,
  type PresentPacket,
} from '@/decisions/scoring/present.js';
import { scoreDecision } from '@/decisions/scoring/score-check.js';
import { scoreOption } from '@/decisions/scoring/score.js';
import type { PacketScores } from '@/decisions/scoring/types.js';

import { allLenses, option, scoreFile } from './fixtures.js';

const WEAK = {
  5: { answers: ['no', 'no', 'yes', 'yes', 'yes'] as const, short: 'Adds a model call' },
};
const ONE_MISS = {
  3: { answers: ['yes', 'no', 'yes', 'yes', 'yes'] as const, short: 'Slower to open when long' },
};

function packetWith(
  overrides: Record<string, Parameters<typeof allLenses>[0]>,
  extra: Partial<PresentPacket> = {},
): PresentPacket {
  const scores: PacketScores = {};
  for (const [key, over] of Object.entries(overrides)) {
    scores[key] = scoreOption(allLenses(over as never), 'yes');
  }
  const keys = Object.keys(overrides);
  return {
    title: 'Where should review results live?',
    options: keys.map((key) => ({ option_key: key, label: `Option ${key}` })),
    recommendation: keys[0],
    scores,
    ...extra,
  };
}

describe('AC-10 AC-11 AC-12 the printed question', () => {
  it('puts the recommended option first with the display name, and one star line each', () => {
    const packet = packetWith({ b: {}, a: ONE_MISS });
    const shown = presentRated(packet, { displayName: 'paqad' })!;
    expect(shown.options.map((o) => o.option_key)).toEqual(['b', 'a']);
    expect(shown.options[0].name).toBe('Option b (Recommended by paqad)');
    expect(shown.options[0].line).toBe('\u2605\u2605\u2605\u2605\u2605 Meets every check');
    expect(shown.options[1].name).toBe('Option a');
    expect(shown.options[1].line).toBe('\u2605\u2605\u2605\u2605\u2606 Slower to open when long');
  });

  it('uses the project display name, and a small tag only up to 12 characters', () => {
    const packet = packetWith({ a: {}, b: ONE_MISS });
    expect(presentRated(packet, { displayName: 'Acme' })!.options[0].name).toContain(
      '(Recommended by Acme)',
    );
    expect(presentRated(packet, { displayName: 'Acme' })!.tag).toBe('Acme');
    const long = presentRated(packet, { displayName: 'Acme Corporation' })!;
    expect(long.tag).toBeUndefined();
    expect(long.options[0].name).toContain('Recommended by Acme Corporation');
  });

  it('prints the exact paqad line, with retries when there were some', () => {
    const packet = packetWith({ a: {}, b: ONE_MISS });
    expect(presentRated(packet, { displayName: 'paqad' })!.header).toBe(
      '\u25b8 paqad rated these on 12 points. They differ on 1.',
    );
    const retried = { ...packet, retries: { count: 2, rounds: [], replaced: [] } };
    expect(presentRated(retried, { displayName: 'paqad' })!.header).toBe(
      '\u25b8 paqad rated these on 12 points after 2 retries. They differ on 1.',
    );
  });

  it('shows only the lenses where the options differ, at most 5 rows', () => {
    const many = Object.fromEntries(
      [2, 3, 5, 6, 7, 10, 11].map((lens) => [
        lens,
        { answers: ['no', 'yes', 'yes', 'yes', 'yes'] as const, short: 'x' },
      ]),
    );
    const packet = packetWith({ a: {}, b: many });
    expect(differingLenses(packet.scores!)).toHaveLength(7);
    const card = presentRated(packet, { displayName: 'paqad' })!.card!;
    expect(card).toHaveLength(6);
    expect(card[1]).toMatch(/: Option a 5\/5 \| Option b [34]\/5$/);
    const same = presentRated(packetWith({ a: {}, b: {} }), { displayName: 'paqad' })!;
    expect(same.card).toHaveLength(1);
  });

  it('prints the three column table the Codex hosts draw', () => {
    const table = presentRated(packetWith({ a: {}, b: ONE_MISS }), {
      displayName: 'paqad',
    })!.table!;
    expect(table[0]).toBe('| Option | Rating | Weakest point |');
    expect(table[2]).toBe(
      '| Option a (Recommended by paqad) | \u2605\u2605\u2605\u2605\u2605 | Meets every check |',
    );
    expect(table[3]).toBe(
      '| Option b | \u2605\u2605\u2605\u2605\u2606 | Slower to open when long |',
    );
  });

  it('says Below the bar under 4 stars, and best of these only after three retries', () => {
    const below = packetWith({ a: WEAK, b: WEAK });
    const early = presentRated(below, { displayName: 'paqad' })!;
    expect(early.options[0].name).toBe('Option a');
    expect(early.options[0].line).toBe(
      '\u2605\u2605\u2605\u2606\u2606 Below the bar. Adds a model call',
    );
    expect(recommendationState(below)).toBe('none');
    const done = { ...below, retries: { count: 3, rounds: [], replaced: [] } };
    expect(recommendationState(done)).toBe('best');
    expect(presentRated(done, { displayName: 'paqad' })!.options[0].name).toBe(
      'Option a (best of these)',
    );
    expect(JSON.stringify(presentRated(done, { displayName: 'paqad' }))).not.toContain(
      'Recommended by',
    );
  });

  it('keeps every printed line within its limit', () => {
    const packet = packetWith({ a: {}, b: ONE_MISS });
    packet.options[0].label = 'L'.repeat(60);
    packet.title = 'T'.repeat(90);
    const shown = presentRated(packet, { displayName: 'paqad' })!;
    expect(Array.from(shown.question)).toHaveLength(70);
    expect(shown.options[0].name.startsWith('L'.repeat(39))).toBe(true);
    for (const entry of shown.options) {
      expect(Array.from(entry.line!.slice(6)).length).toBeLessThanOrEqual(60);
    }
    expect(shownTextProblems(packet)).toEqual([
      'question is 90 characters. The limit is 70.',
      'options[0].name is 60 characters. The limit is 40.',
    ]);
  });

  it('shows a fixed question as recommended, and says fixed rule only in auto mode', () => {
    const packet: PresentPacket = {
      title: 'Open a pull request for this change?',
      options: [
        { option_key: 'yes', label: 'Open a PR now' },
        { option_key: 'no', label: 'Commit only' },
      ],
      recommendation: 'yes',
      fixed: true,
    };
    expect(presentFixed(packet).options[0].name).toBe('Open a PR now (recommended)');
    expect(presentFixed(packet).note).toBeUndefined();
    expect(presentFixed(packet, { auto: true }).note).toBe('Fixed rule, not rated');
    expect(presentFixed({ ...packet, recommendation: null }, { auto: true }).note).toBeUndefined();
  });
});

describe('AC-1 AC-13 check prints the score step, then the starred question', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'paqad-present-'));
    writeFileSync(join(root, 'package.json'), '{\n  "name": "x"\n}\n');
  });

  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('asks for the rating first and then prints the stars', () => {
    const result = createPendingDecision(root, {
      category: 'architecture-path',
      title: 'Where should review results live?',
      context: 'c',
      options: [
        { option_key: 'inline', label: 'In the review file' },
        { option_key: 'ledger', label: 'In the ledger' },
      ],
      scored: true,
      agentWorded: true,
    });
    const created = formatCreateOutput(root, result);
    expect(created).toMatchObject({ score_check: { required: true } });
    const waiting = checkDecision(root, result.id);
    expect(waiting).toMatchObject({ score_check: { required: true } });
    expect('question' in waiting).toBe(false);

    scoreDecision(
      root,
      result.id,
      scoreFile(option('inline', ONE_MISS as never), option('ledger')),
      { displayName: 'paqad' },
    );
    const asked = checkDecision(root, result.id) as { question: Record<string, unknown> };
    expect(asked.question.question).toBe('Where should review results live?');
    expect((asked.question.options as { label: string }[])[0].label).toBe(
      'In the ledger (Recommended by paqad)',
    );
    expect(asked.question.header).toMatch(/rated these on 12 points/);
    expect(readPendingContractPacket(root, result.id)!.score_check!.status).toBe('done');
  });

  it('refuses a weak lens with no short line', () => {
    const { id } = createPendingDecision(root, {
      category: 'architecture-path',
      title: 'A question with weak lenses?',
      context: 'c',
      options: [
        { option_key: 'inline', label: 'In the review file' },
        { option_key: 'ledger', label: 'In the ledger' },
      ],
      scored: true,
    });
    const file = scoreFile(option('inline'), option('ledger', ONE_MISS as never));
    delete (file.options[1].lenses[2] as { short?: string }).short;
    expect(() => scoreDecision(root, id, file)).toThrow(/has no short line/);
    (file.options[1].lenses[2] as { short?: string }).short = 'x'.repeat(61);
    expect(() => scoreDecision(root, id, file)).toThrow(/is 61 characters. The limit is 60/);
  });
});
