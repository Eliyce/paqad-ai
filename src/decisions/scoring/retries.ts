import { STAR_BAR } from './lenses.js';
import { ScoringRefusal } from './score.js';
import type {
  EvidencePointer,
  OptionScore,
  PacketRetries,
  PacketScores,
  ReplacedOption,
} from './types.js';

export const MAX_RETRIES = 3;

export interface NextRound {
  scores: PacketScores;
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

function evidenceKey(pointer: EvidencePointer): string {
  return JSON.stringify(pointer);
}

function unjustifiedRise(
  before: OptionScore,
  after: OptionScore,
  changed: string | undefined,
): number | null {
  if (changed !== undefined && changed.trim() !== '') return null;
  for (const lens of after.lenses) {
    const earlier = before.lenses.find((entry) => entry.lens === lens.lens);
    if (!earlier || !lens.applicable || lens.score === null) continue;
    const earlierScore = earlier.applicable && earlier.score !== null ? earlier.score : -1;
    if (lens.score <= earlierScore) continue;
    const known = new Set(earlier.evidence.map(evidenceKey));
    if (lens.evidence.every((pointer) => known.has(evidenceKey(pointer)))) return lens.lens;
  }
  return null;
}

export function firstRound(scores: PacketScores): RoundResult {
  return {
    scores,
    retries: { count: 0, rounds: [{ round: 0, scores, changed: {} }], replaced: [] },
  };
}

export function nextRound(
  previous: PacketScores,
  retries: PacketRetries,
  next: NextRound,
): RoundResult {
  const status = retryStatus(previous, retries);
  if (status.belowBar.length === 0) {
    throw new ScoringRefusal(
      'Every option already has 4 stars or more, so no retry starts and the rating stays as it is.',
    );
  }
  if (retries.count >= MAX_RETRIES) {
    throw new ScoringRefusal(
      `A fourth retry is refused. The ${MAX_RETRIES} retries are used, so the top rated option stands and a person decides.`,
    );
  }
  for (const [key, score] of Object.entries(next.scores)) {
    const before = previous[key];
    if (!before) continue;
    const lens = unjustifiedRise(before, score, next.changed[key]);
    if (lens !== null) {
      throw new ScoringRefusal(
        `Option ${key} rates higher on lens ${lens} with no change to the option and no new evidence. Say what changed or point to new evidence.`,
      );
    }
  }
  const round = retries.count + 1;
  const replaced: ReplacedOption[] = [...retries.replaced];
  for (const [key, score] of Object.entries(previous)) {
    if (next.scores[key]) continue;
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
    scores: next.scores,
    retries: {
      count: round,
      rounds: [...retries.rounds, { round, scores: next.scores, changed: next.changed }],
      replaced,
    },
  };
}
