import { STAR_BAR } from './lenses.js';
import { NotYetRefusal, ScoringRefusal, summarize } from './score.js';
import type {
  EvidencePointer,
  HeldLens,
  LensScore,
  OptionScore,
  PacketRetries,
  PacketScores,
  ReplacedOption,
} from './types.js';

export const MAX_RETRIES = 3;

export interface NextRound {
  scores: PacketScores;
  changedKeys: ReadonlySet<string>;
  changed: Record<string, string>;
  replaced: { option_key: string; why: string }[];
  labelOf: (optionKey: string) => string;
}

export interface RoundResult {
  scores: PacketScores;
  retries: PacketRetries;
}

export interface RetryStatus {
  needsRetry: boolean;
  retriesUsed: number;
  retriesLeft: number;
  exhausted: boolean;
  belowBar: string[];
}

export function optionsBelowBar(scores: PacketScores): string[] {
  return Object.entries(scores)
    .filter(([, score]) => score.stars < STAR_BAR)
    .map(([key]) => key);
}

export function retryStatus(
  scores: PacketScores | undefined,
  retries: PacketRetries | undefined,
): RetryStatus {
  const used = retries?.count ?? 0;
  const belowBar = scores ? optionsBelowBar(scores) : [];
  const exhausted = used >= MAX_RETRIES;
  return {
    needsRetry: belowBar.length > 0 && !exhausted,
    retriesUsed: used,
    retriesLeft: Math.max(0, MAX_RETRIES - used),
    exhausted,
    belowBar,
  };
}

function citedLines(score: OptionScore): Set<string> {
  const cited = new Set<string>();
  for (const lens of score.lenses) {
    for (const pointer of lens.evidence) {
      if (pointer.kind === 'file') cited.add(lineKey(pointer));
    }
  }
  return cited;
}

function lineKey(pointer: EvidencePointer & { kind: 'file' }): string {
  return `${pointer.path}:${pointer.line ?? ''}`;
}

function hasNewLine(evidence: readonly EvidencePointer[], cited: ReadonlySet<string>): boolean {
  return evidence.some((pointer) => pointer.kind === 'file' && !cited.has(lineKey(pointer)));
}

function holdRises(
  before: OptionScore,
  after: OptionScore,
  optionKey: string,
): { score: OptionScore; held: HeldLens[] } {
  const held: HeldLens[] = [];
  const cited = citedLines(before);
  const lenses: LensScore[] = after.lenses.map((lens) => {
    const earlier = before.lenses.find((entry) => entry.lens === lens.lens);
    if (!earlier || !lens.applicable || lens.score === null) return lens;
    const earlierScore = earlier.applicable && earlier.score !== null ? earlier.score : -1;
    if (lens.score <= earlierScore) return lens;
    if (hasNewLine(lens.evidence, cited)) return lens;
    held.push({ option_key: optionKey, lens: lens.lens });
    return earlier;
  });
  return held.length === 0 ? { score: after, held } : { score: summarize(lenses), held };
}

export function firstRound(scores: PacketScores): RoundResult {
  return {
    scores,
    retries: { count: 0, rounds: [{ round: 0, scores, changed: {} }], replaced: [] },
  };
}

function holdUnchanged(
  previous: PacketScores,
  next: PacketScores,
  changedKeys: ReadonlySet<string>,
): { scores: PacketScores; held: HeldLens[] } {
  const held: HeldLens[] = [];
  const scores: PacketScores = {};
  for (const [key, score] of Object.entries(next)) {
    const before = previous[key];
    if (!before || changedKeys.has(key)) {
      scores[key] = score;
      continue;
    }
    const outcome = holdRises(before, score, key);
    scores[key] = outcome.score;
    held.push(...outcome.held);
  }
  return { scores, held };
}

export function replaceRound(
  previous: PacketScores,
  retries: PacketRetries,
  next: PacketScores,
): RoundResult {
  const { scores, held } = holdUnchanged(previous, next, new Set());
  const earlier = retries.rounds.map((entry, index) =>
    index === retries.rounds.length - 1 ? { ...entry, replaced: true as const } : entry,
  );
  return {
    scores,
    retries: {
      ...retries,
      rounds: [
        ...earlier,
        { round: retries.count, scores, changed: {}, ...(held.length > 0 ? { held } : {}) },
      ],
      rated_again: true,
    },
  };
}

export function nextRound(
  previous: PacketScores,
  retries: PacketRetries,
  next: NextRound,
): RoundResult {
  const status = retryStatus(previous, retries);
  if (status.belowBar.length === 0) {
    throw new NotYetRefusal(
      'Every option already has 4 stars or more, so no retry starts and the rating stays as it is.',
    );
  }
  if (retries.count >= MAX_RETRIES) {
    throw new NotYetRefusal(
      `A fourth retry is refused. The ${MAX_RETRIES} retries are used, so the top rated option stands and a person decides.`,
    );
  }
  const { scores, held } = holdUnchanged(previous, next.scores, next.changedKeys);
  const round = retries.count + 1;
  const replaced: ReplacedOption[] = [...retries.replaced];
  for (const [key, score] of Object.entries(previous)) {
    if (scores[key]) continue;
    const reason = next.replaced.find((entry) => entry.option_key === key)?.why?.trim();
    if (!reason) {
      throw new ScoringRefusal(
        `Option ${key} is gone from the new rating with no reason. A replaced option needs a reason.`,
      );
    }
    replaced.push({
      option_key: key,
      label: next.labelOf(key),
      why: reason,
      round,
      stars: score.stars,
      scores: score,
    });
  }
  return {
    scores,
    retries: {
      ...retries,
      count: round,
      rounds: [
        ...retries.rounds,
        { round, scores, changed: next.changed, ...(held.length > 0 ? { held } : {}) },
      ],
      replaced,
    },
  };
}
