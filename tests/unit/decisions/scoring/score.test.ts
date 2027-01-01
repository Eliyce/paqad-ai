import { describe, expect, it } from 'vitest';

import { LENSES } from '@/decisions/scoring/lenses.js';
import {
  ScoringRefusal,
  buildLensScore,
  lensLabel,
  lensScoreFor,
  recomputedStars,
  scoreOption,
  weakestPointText,
} from '@/decisions/scoring/score.js';

import { allLenses, lensRating } from './fixtures.js';

describe('the lenses', () => {
  it('AC-23 asks points 1 to 11, 13 and 14, of exactly 5 checks each', () => {
    expect(LENSES.map((lens) => lens.number)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 14]);
    for (const lens of LENSES) expect(lens.checks).toHaveLength(5);
  });

  it('marks the must checks exactly as the design lists them', () => {
    const musts = LENSES.flatMap((lens) => lens.checks.filter((c) => c.must).map((c) => c.id));
    expect(musts).toEqual([
      '1.1',
      '1.2',
      '8.1',
      '8.2',
      '9.1',
      '9.2',
      '11.1',
      '13.1',
      '13.2',
      '14.1',
      '14.2',
    ]);
  });

  it('answers check 4.5 by script and AC-24 lets lenses 1, 8, 9, 13 and 14 never be not applicable', () => {
    const scripted = LENSES.flatMap((lens) => lens.checks.filter((c) => c.scriptAnswered));
    expect(scripted.map((c) => c.id)).toEqual(['4.5']);
    expect(LENSES.filter((l) => l.neverNotApplicable).map((l) => l.number)).toEqual([
      1, 8, 9, 13, 14,
    ]);
  });
});

describe('AC-1 a lens score is its yes count and an option takes its lowest lens', () => {
  it('counts yes answers, and unknown counts as no', () => {
    const lens = LENSES[1];
    expect(lensScoreFor(lens, ['yes', 'yes', 'yes', 'yes', 'yes'])).toBe(5);
    expect(lensScoreFor(lens, ['yes', 'no', 'yes', 'yes', 'yes'])).toBe(4);
    expect(lensScoreFor(lens, ['yes', 'unknown', 'yes', 'yes', 'yes'])).toBe(4);
    expect(lensScoreFor(lens, ['no', 'no', 'no', 'no', 'no'])).toBe(0);
  });

  it('caps a lens at 3 when a must check is not a yes', () => {
    const lens = LENSES[0];
    expect(lensScoreFor(lens, ['no', 'yes', 'yes', 'yes', 'yes'])).toBe(3);
    expect(lensScoreFor(lens, ['unknown', 'yes', 'yes', 'yes', 'yes'])).toBe(3);
    expect(lensScoreFor(lens, ['yes', 'yes', 'no', 'no', 'no'])).toBe(2);
  });

  it('gives an option the lowest lens, never an average', () => {
    const rated = scoreOption(
      allLenses({ 5: { answers: ['no', 'yes', 'yes', 'yes', 'yes'] } }),
      'yes',
    );
    expect(rated.stars).toBe(4);
    expect(rated.lowest_lens).toBe(5);
    expect(rated.missed_checks).toBe(1);
    const weak = scoreOption(
      allLenses({ 1: { answers: ['no', 'yes', 'yes', 'yes', 'yes'] } }),
      'yes',
    );
    expect(weak.stars).toBe(3);
  });

  it('shows a lens that does not apply as not applicable, never as a 5', () => {
    const rated = scoreOption(
      allLenses({ 2: { applicable: false, reason: 'A naming question never scales.' } }),
      'yes',
    );
    const lens2 = rated.lenses.find((entry) => entry.lens === 2)!;
    expect(lens2.score).toBeNull();
    expect(lensLabel(lens2)).toBe('not applicable');
    expect(rated.stars).toBe(5);
  });

  it('refuses not applicable on lenses 1, 8, 9, 13 and 14', () => {
    for (const lens of [1, 8, 9, 13, 14]) {
      expect(() => buildLensScore({ lens, applicable: false, reason: 'No.' }, 'yes')).toThrow(
        /never be marked not applicable/,
      );
    }
  });

  it('writes check 4.5 from the script, whatever the agent gave', () => {
    const lens4 = lensRating(4, ['yes', 'yes', 'yes', 'yes', 'yes']);
    expect(buildLensScore(lens4, 'no').score).toBe(4);
    expect(buildLensScore(lensRating(4, ['yes', 'yes', 'yes', 'yes']), 'yes').score).toBe(5);
  });

  it('refuses a missing lens, reason, evidence or answer', () => {
    expect(() => scoreOption(allLenses().slice(1), 'yes')).toThrow(/Lens 1 has no rating/);
    expect(() => buildLensScore(lensRating(3, 'all-yes', { reason: '  ' }), 'yes')).toThrow(
      /no reason/,
    );
    expect(() => buildLensScore(lensRating(3, 'all-yes', { evidence: [] }), 'yes')).toThrow(
      /no evidence/,
    );
    expect(() => buildLensScore(lensRating(3, ['yes', 'yes']), 'yes')).toThrow(ScoringRefusal);
    expect(() =>
      buildLensScore(lensRating(3, ['yes', 'yes', 'maybe', 'yes', 'yes'] as never), 'yes'),
    ).toThrow(/yes, no or unknown/);
    expect(() => scoreOption([...allLenses(), lensRating(2)], 'yes')).toThrow(/rated twice/);
  });

  it('rebuilds stars from the five answers so a stored score can be checked', () => {
    const rated = scoreOption(allLenses(), 'yes');
    expect(recomputedStars(rated)).toBe(5);
    rated.lenses[2].answers = ['no', 'no', 'no', 'no', 'no'];
    expect(recomputedStars(rated)).toBe(0);
  });

  it('names the weakest point from the weakest lens and its missed check', () => {
    const rated = scoreOption(
      allLenses({
        3: { answers: ['yes', 'no', 'yes', 'yes', 'yes'], reason: 'It adds a pattern.' },
      }),
      'yes',
    );
    expect(weakestPointText(rated)).toContain('Easy to maintain: It adds a pattern.');
    expect(weakestPointText(rated)).toContain('follows a pattern already used');
  });
});
