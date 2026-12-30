import { describe, expect, it } from 'vitest';

import { countLeavesBehind, scriptAnswerForLessBehind } from '@/decisions/scoring/leaves-behind.js';
import { rankOptions, recommendedOption, type RankableOption } from '@/decisions/scoring/order.js';
import { ScoringRefusal, scoreOption } from '@/decisions/scoring/score.js';

import { allLenses } from './fixtures.js';

function ranked(
  key: string,
  overrides: Parameters<typeof allLenses>[0] = {},
  extra: Partial<RankableOption> = {},
): RankableOption {
  return { option_key: key, score: scoreOption(allLenses(overrides), 'yes'), ...extra };
}

describe('AC-3 ordering puts the lean option first when stars tie', () => {
  it('orders by stars first', () => {
    const low = ranked('low', { 5: { answers: ['no', 'no', 'yes', 'yes', 'yes'] } });
    const high = ranked('high');
    expect(rankOptions([low, high]).map((o) => o.option_key)).toEqual(['high', 'low']);
  });

  it('breaks a star tie by the fewest missed checks', () => {
    const twoMissed = ranked('two', {
      2: { answers: ['no', 'yes', 'yes', 'yes', 'yes'] },
      3: { answers: ['no', 'yes', 'yes', 'yes', 'yes'] },
    });
    const oneMissed = ranked('one', { 2: { answers: ['no', 'yes', 'yes', 'yes', 'yes'] } });
    expect(recommendedOption([twoMissed, oneMissed])?.option_key).toBe('one');
  });

  it('breaks a tie by the least left behind, even when it is more work to build', () => {
    const big = ranked(
      'big',
      {},
      { leaves_behind: countLeavesBehind('big', { added: { files: 4 } }) },
    );
    const lean = ranked(
      'lean',
      {},
      { leaves_behind: countLeavesBehind('lean', { added: { files: 1 } }) },
    );
    expect(recommendedOption([big, lean])?.option_key).toBe('lean');
  });

  it('counts removed code as a plus', () => {
    const adds = ranked(
      'adds',
      {},
      { leaves_behind: countLeavesBehind('adds', { added: { files: 1 } }) },
    );
    const removes = ranked(
      'removes',
      {},
      {
        leaves_behind: countLeavesBehind('removes', { added: { files: 1 }, removed: { files: 2 } }),
      },
    );
    expect(recommendedOption([adds, removes])?.option_key).toBe('removes');
  });

  it('then prefers the easiest to undo', () => {
    const hard = ranked('hard', {}, { undo_class: 'cannot' });
    const easy = ranked('easy', {}, { undo_class: 'easy' });
    expect(recommendedOption([hard, easy])?.option_key).toBe('easy');
  });

  it('then reads lens 1, 8, 9, 12 before the rest', () => {
    const five = { answers: ['yes', 'yes', 'yes', 'yes', 'yes'] } as const;
    const weakEight = ranked('eight', {
      8: { answers: ['yes', 'yes', 'no', 'yes', 'yes'] },
      2: five,
    });
    const weakTwo = ranked('two', { 2: { answers: ['yes', 'yes', 'yes', 'yes', 'no'] } });
    expect(weakEight.score.missed_checks).toBe(weakTwo.score.missed_checks);
    expect(weakEight.score.stars).toBe(weakTwo.score.stars);
    expect(recommendedOption([weakEight, weakTwo])?.option_key).toBe('two');
  });

  it('falls back to the option key so the order is stable', () => {
    expect(rankOptions([ranked('b'), ranked('a')]).map((o) => o.option_key)).toEqual(['a', 'b']);
  });
});

describe('leaves behind counts', () => {
  it('counts files, public functions, settings, packages and jobs, added minus removed', () => {
    const entry = countLeavesBehind('a', {
      added: { files: 2, settings: 1 },
      removed: { jobs: 1 },
    });
    expect(entry.net).toBe(2);
    expect(entry.added.files).toBe(2);
    expect(entry.removed.jobs).toBe(1);
  });

  it('does not count tests or docs, and refuses bad numbers', () => {
    expect(() => countLeavesBehind('a', { added: { tests: 3 } as never })).toThrow(
      /Tests and docs are not/,
    );
    expect(() => countLeavesBehind('a', { added: { docs: 1 } as never })).toThrow(ScoringRefusal);
    expect(() => countLeavesBehind('a', { added: { files: -1 } })).toThrow(/whole number/);
    expect(countLeavesBehind('a', undefined).net).toBe(0);
  });

  it('answers check 4.5 no only when another full-job option leaves less', () => {
    const entries = [
      { option_key: 'a', net: 3, fullJob: true },
      { option_key: 'b', net: 1, fullJob: true },
      { option_key: 'c', net: 0, fullJob: false },
    ];
    expect(scriptAnswerForLessBehind('a', entries)).toBe('no');
    expect(scriptAnswerForLessBehind('b', entries)).toBe('yes');
    expect(scriptAnswerForLessBehind('c', entries)).toBe('yes');
    expect(scriptAnswerForLessBehind('x', entries)).toBe('unknown');
  });
});
