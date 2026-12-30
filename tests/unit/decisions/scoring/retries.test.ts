import { describe, expect, it } from 'vitest';

import {
  MAX_RETRIES,
  firstRound,
  nextRound,
  retryStatus,
  type NextRound,
} from '@/decisions/scoring/retries.js';
import { scoreOption } from '@/decisions/scoring/score.js';
import type { PacketScores, PacketRetries } from '@/decisions/scoring/types.js';

import { FILE_EVIDENCE, allLenses } from './fixtures.js';

const WEAK = { 5: { answers: ['no', 'no', 'yes', 'yes', 'yes'] as const } };

function scored(overrides: Parameters<typeof allLenses>[0] = {}) {
  return scoreOption(allLenses(overrides as never), 'yes');
}

function round(scores: PacketScores, extra: Partial<NextRound> = {}): NextRound {
  return {
    scores,
    changedKeys: new Set<string>(),
    changed: {},
    replaced: [],
    labelOf: (key) => `Label ${key}`,
    ...extra,
  };
}

describe('AC-7 a retry starts only when an option is below 4', () => {
  it('does not count the first rating as a retry', () => {
    const first = firstRound({ a: scored(WEAK as never), b: scored() });
    expect(first.retries.count).toBe(0);
    expect(first.retries.rounds).toHaveLength(1);
    const status = retryStatus(first.scores, first.retries);
    expect(status.needsRetry).toBe(true);
    expect(status.belowBar).toEqual(['a']);
    expect(status.retriesLeft).toBe(3);
  });

  it('starts no retry when every option has 4 stars or more', () => {
    const first = firstRound({ a: scored(), b: scored() });
    expect(retryStatus(first.scores, first.retries).needsRetry).toBe(false);
    expect(() => nextRound(first.scores, first.retries, round(first.scores))).toThrow(
      /no retry starts/,
    );
  });
});

describe('AC-8 exactly three retries, then the fourth is refused', () => {
  function runThree(): { scores: PacketScores; retries: PacketRetries } {
    let state = firstRound({ a: scored(WEAK as never), b: scored() });
    for (let index = 1; index <= MAX_RETRIES; index += 1) {
      state = nextRound(
        state.scores,
        state.retries,
        round(
          { a: scored(WEAK as never), b: scored() },
          { changedKeys: new Set(['a']), changed: { a: `try ${index}` } },
        ),
      );
    }
    return state;
  }

  it('counts retries and keeps every round in the file', () => {
    const state = runThree();
    expect(state.retries.count).toBe(3);
    expect(state.retries.rounds.map((entry) => entry.round)).toEqual([0, 1, 2, 3]);
    const status = retryStatus(state.scores, state.retries);
    expect(status.exhausted).toBe(true);
    expect(status.needsRetry).toBe(false);
  });

  it('refuses a fourth retry', () => {
    const state = runThree();
    expect(() =>
      nextRound(
        state.scores,
        state.retries,
        round(state.scores, { changedKeys: new Set(['a']), changed: { a: 'again' } }),
      ),
    ).toThrow(/fourth retry is refused/);
  });
});

describe('AC-9 a score that rises needs a changed option or new evidence', () => {
  const improved = { 5: { answers: ['yes', 'yes', 'yes', 'yes', 'yes'] as const } };

  it('AC-9 keeps the old lower lens score when nothing changed, with no refusal, and records the hold', () => {
    const first = firstRound({ a: scored(WEAK as never), b: scored() });
    const next = nextRound(
      first.scores,
      first.retries,
      round({ a: scored(improved as never), b: scored() }),
    );
    expect(next.scores.a.stars).toBe(3);
    expect(next.scores.a.lenses.find((entry) => entry.lens === 5)!.answers).toEqual([
      'no',
      'no',
      'yes',
      'yes',
      'yes',
    ]);
    expect(next.retries.rounds[1].held).toEqual([{ option_key: 'a', lens: 5 }]);
    expect(next.retries.count).toBe(1);
  });

  it('accepts the rise when the option changed', () => {
    const first = firstRound({ a: scored(WEAK as never), b: scored() });
    const next = nextRound(
      first.scores,
      first.retries,
      round(
        { a: scored(improved as never), b: scored() },
        { changedKeys: new Set(['a']), changed: { a: 'Drops the extra call.' } },
      ),
    );
    expect(next.retries.count).toBe(1);
    expect(next.retries.rounds[1].changed.a).toBe('Drops the extra call.');
  });

  it('AC-9 holds the rise when the only evidence is a rule, a note or a line already cited', () => {
    const first = firstRound({ a: scored(WEAK as never), b: scored() });
    const pointers = [
      [FILE_EVIDENCE, { kind: 'rule' as const, rule_id: 'R-1' }],
      [{ kind: 'nothing_found' as const, search: 'extra call' }],
      [{ ...FILE_EVIDENCE }, { kind: 'file' as const, path: 'package.json', line: 1 }],
    ];
    for (const evidence of pointers) {
      const next = nextRound(
        first.scores,
        first.retries,
        round({ a: scored({ 5: { ...improved[5], evidence } } as never), b: scored() }),
      );
      expect(next.scores.a.stars).toBe(3);
      expect(next.retries.rounds[1].held).toEqual([{ option_key: 'a', lens: 5 }]);
    }
  });

  it('AC-9 lets a rise stand when it cites a file and line not cited before', () => {
    const first = firstRound({ a: scored(WEAK as never), b: scored() });
    const next = nextRound(
      first.scores,
      first.retries,
      round({
        a: scored({
          5: { ...improved[5], evidence: [{ kind: 'file', path: 'package.json', line: 9 }] },
        } as never),
        b: scored(),
      }),
    );
    expect(next.scores.a.stars).toBe(5);
    expect(next.retries.rounds[1].held).toBeUndefined();
  });

  it('accepts the rise when there is new evidence', () => {
    const first = firstRound({ a: scored(WEAK as never), b: scored() });
    const withNew = {
      5: {
        ...improved[5],
        evidence: [FILE_EVIDENCE, { kind: 'file' as const, path: 'README.md', line: 2 }],
      },
    };
    const next = nextRound(
      first.scores,
      first.retries,
      round({ a: scored(withNew as never), b: scored() }),
    );
    expect(next.scores.a.stars).toBe(5);
    expect(next.retries.rounds[1].held).toBeUndefined();
  });

  it('lets a score that stays the same or falls through unchanged', () => {
    const first = firstRound({ a: scored(WEAK as never), b: scored() });
    expect(() =>
      nextRound(first.scores, first.retries, round({ a: scored(WEAK as never), b: scored() })),
    ).not.toThrow();
  });
});

describe('replaced options are kept with their scores and why', () => {
  it('keeps a replaced option with its reason, and refuses a dropped one with none', () => {
    const first = firstRound({ a: scored(WEAK as never), b: scored() });
    expect(() =>
      nextRound(first.scores, first.retries, round({ b: scored(), c: scored() })),
    ).toThrow(/needs a reason/);
    const next = nextRound(
      first.scores,
      first.retries,
      round(
        { b: scored(), c: scored() },
        { replaced: [{ option_key: 'a', why: 'It pulled a second source of truth.' }] },
      ),
    );
    expect(next.retries.replaced).toHaveLength(1);
    expect(next.retries.replaced[0]).toMatchObject({
      option_key: 'a',
      label: 'Label a',
      why: 'It pulled a second source of truth.',
      round: 1,
      stars: 3,
    });
    expect(next.retries.replaced[0].scores.lenses).toHaveLength(12);
  });
});
