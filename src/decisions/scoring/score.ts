import {
  CHECKS_PER_LENS,
  LENSES,
  LENS_ORDER_FOR_TIES,
  MUST_CAP,
  SCRIPT_ANSWERED_CHECK,
  lensByNumber,
  type Lens,
} from './lenses.js';
import {
  CHECK_ANSWERS,
  type CheckAnswer,
  type LensRatingInput,
  type LensScore,
  type OptionScore,
} from './types.js';

export class ScoringRefusal extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'ScoringRefusal';
  }
}

export class NotYetRefusal extends ScoringRefusal {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'NotYetRefusal';
  }
}

export const NOT_APPLICABLE_LABEL = 'not applicable';

export function lensScoreFor(lens: Lens, answers: readonly CheckAnswer[]): number {
  let yes = 0;
  let mustFailed = false;
  lens.checks.forEach((check, index) => {
    if (answers[index] === 'yes') yes += 1;
    else if (check.must) mustFailed = true;
  });
  return mustFailed ? Math.min(yes, MUST_CAP) : yes;
}

export function missedChecksFor(lens: Lens, answers: readonly CheckAnswer[]): string[] {
  return lens.checks.filter((_, index) => answers[index] !== 'yes').map((check) => check.id);
}

function cleanAnswers(
  lens: Lens,
  input: LensRatingInput,
  scriptAnswer: CheckAnswer,
): CheckAnswer[] {
  const given = input.answers ?? [];
  const scripted = lens.checks.some((check) => check.id === SCRIPT_ANSWERED_CHECK);
  const expected = scripted ? CHECKS_PER_LENS - 1 : CHECKS_PER_LENS;
  const accepted = scripted ? [expected, CHECKS_PER_LENS] : [expected];
  if (!accepted.includes(given.length)) {
    throw new ScoringRefusal(
      `Lens ${lens.number} needs ${expected} yes or no answers, and it has ${given.length}.`,
    );
  }
  const answers = given.slice(0, expected);
  for (const [index, answer] of answers.entries()) {
    if (!CHECK_ANSWERS.includes(answer)) {
      throw new ScoringRefusal(
        `Lens ${lens.number} check ${index + 1} must be yes, no or unknown, not "${String(answer)}".`,
      );
    }
  }
  return scripted ? [...answers, scriptAnswer] : answers;
}

export function buildLensScore(input: LensRatingInput, scriptAnswer: CheckAnswer): LensScore {
  const lens = lensByNumber(input.lens);
  if (lens === undefined) throw new ScoringRefusal(`Lens ${String(input.lens)} does not exist.`);
  const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
  if (reason === '') throw new ScoringRefusal(`Lens ${lens.number} has no reason.`);
  if (input.applicable === false) {
    if (lens.neverNotApplicable) {
      throw new ScoringRefusal(
        `Lens ${lens.number} (${lens.name}) can never be marked not applicable.`,
      );
    }
    return {
      lens: lens.number,
      applicable: false,
      score: null,
      answers: [],
      missed: [],
      reason,
      evidence: [],
    };
  }
  const evidence = input.evidence ?? [];
  if (evidence.length === 0) throw new ScoringRefusal(`Lens ${lens.number} has no evidence.`);
  const answers = cleanAnswers(lens, input, scriptAnswer);
  return {
    lens: lens.number,
    applicable: true,
    score: lensScoreFor(lens, answers),
    answers,
    missed: missedChecksFor(lens, answers),
    reason,
    ...(input.short !== undefined ? { short: input.short } : {}),
    evidence,
  };
}

export function assertEveryLensRated(inputs: readonly LensRatingInput[]): void {
  const seen = new Set<number>();
  for (const input of inputs) {
    if (seen.has(input.lens)) throw new ScoringRefusal(`Lens ${input.lens} is rated twice.`);
    if (!LENSES.some((lens) => lens.number === input.lens)) {
      throw new ScoringRefusal(`Lens ${String(input.lens)} does not exist.`);
    }
    seen.add(input.lens);
  }
  const missing = LENSES.filter((lens) => !seen.has(lens.number)).map((lens) => lens.number);
  if (missing.length > 0) {
    throw new ScoringRefusal(
      `Lens ${missing.join(', ')} has no rating. All ${LENSES.length} lenses are needed.`,
    );
  }
}

export function scoreOption(
  inputs: readonly LensRatingInput[],
  scriptAnswer: CheckAnswer,
): OptionScore {
  assertEveryLensRated(inputs);
  const lenses = inputs
    .map((input) => buildLensScore(input, scriptAnswer))
    .sort((left, right) => left.lens - right.lens);
  return summarize(lenses);
}

export function summarize(lenses: LensScore[]): OptionScore {
  const rated = lenses.filter((entry) => entry.applicable && entry.score !== null);
  const stars = Math.min(...rated.map((entry) => entry.score as number));
  const lowest = weakestLens({ lenses } as OptionScore);
  return {
    stars,
    lowest_lens: lowest?.lens ?? 1,
    missed_checks: lenses.reduce((sum, entry) => sum + entry.missed.length, 0),
    lenses,
  };
}

export function weakestLens(option: Pick<OptionScore, 'lenses'>): LensScore | undefined {
  const rated = option.lenses.filter((entry) => entry.applicable && entry.score !== null);
  return [...rated].sort(
    (left, right) =>
      (left.score as number) - (right.score as number) ||
      LENS_ORDER_FOR_TIES.indexOf(left.lens) - LENS_ORDER_FOR_TIES.indexOf(right.lens),
  )[0];
}

export function lensLabel(entry: LensScore): string {
  return entry.applicable && entry.score !== null ? `${entry.score}/5` : NOT_APPLICABLE_LABEL;
}

export function recomputedStars(option: OptionScore): number | null {
  const rebuilt = option.lenses.map((entry) => {
    const lens = lensByNumber(entry.lens);
    if (!entry.applicable || lens === undefined) return null;
    return lensScoreFor(lens, entry.answers);
  });
  const rated = rebuilt.filter((value): value is number => value !== null);
  return rated.length === 0 ? null : Math.min(...rated);
}

export function scoresMatchAnswers(option: OptionScore): boolean {
  const lensesMatch = option.lenses.every((entry) => {
    const lens = lensByNumber(entry.lens);
    if (lens === undefined) return false;
    if (!entry.applicable) return entry.score === null;
    return entry.score === lensScoreFor(lens, entry.answers);
  });
  return lensesMatch && recomputedStars(option) === option.stars;
}

export function weakestPointText(option: OptionScore): string {
  const weakest = weakestLens(option);
  if (weakest === undefined) return 'Not rated.';
  const lens = lensByNumber(weakest.lens);
  const missed = weakest.missed[0];
  const check = lens?.checks.find((entry) => entry.id === missed);
  const base = `${lens?.name ?? `Lens ${weakest.lens}`}: ${weakest.reason}`;
  return check && weakest.score !== null && weakest.score < 5
    ? `${base} (misses: ${check.text})`
    : base;
}
