import type {
  CheckAnswer,
  LensRatingInput,
  OptionRatingInput,
  ScoreFileInput,
} from '@/decisions/scoring/types.js';

export const FILE_EVIDENCE = { kind: 'file' as const, path: 'package.json', line: 1 };

export function lensRating(
  lens: number,
  answers: CheckAnswer[] | 'all-yes' = 'all-yes',
  extra: Partial<LensRatingInput> = {},
): LensRatingInput {
  const full: CheckAnswer[] = answers === 'all-yes' ? ['yes', 'yes', 'yes', 'yes', 'yes'] : answers;
  return {
    lens,
    answers: full,
    reason: `Lens ${lens} holds.`,
    short: 'Leaves more to look after',
    evidence: [FILE_EVIDENCE],
    ...extra,
  };
}

export function allLenses(overrides: Record<number, Partial<LensRatingInput>> = {}) {
  return Array.from({ length: 12 }, (_, index) => {
    const lens = index + 1;
    return lensRating(lens, 'all-yes', overrides[lens]);
  });
}

export function option(
  key: string,
  overrides: Record<number, Partial<LensRatingInput>> = {},
  extra: Partial<OptionRatingInput> = {},
): OptionRatingInput {
  return { option_key: key, lenses: allLenses(overrides), ...extra };
}

export function scoreFile(...options: OptionRatingInput[]): ScoreFileInput {
  return { options };
}
