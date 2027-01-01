import type { PaqadHudSnapshot } from './types';

export interface DecisionCounts {
  decided: number;
  rating: number;
  waiting: number;
  notRecorded: number;
}

export const COUNT_LABEL = 'Decisions: ';
export const COUNT_NONE = 'No decisions yet';
export const WIDE_COUNT_COLUMNS = 80;

export function decisionCounts(snapshot: PaqadHudSnapshot | null): DecisionCounts {
  const decisions = snapshot?.decisions;
  return {
    decided: Math.max(decisions?.resolved ?? 0, decisions?.resolved_rows.length ?? 0),
    rating: decisions?.rating.length ?? 0,
    waiting: decisions?.pending.length ?? 0,
    notRecorded: decisions?.not_recorded.length ?? 0,
  };
}

export function countParts(counts: DecisionCounts, narrow = false): string {
  return [
    counts.decided > 0 ? `${counts.decided} decided` : null,
    counts.rating > 0 ? `${counts.rating} ${narrow ? 'rating' : 'being rated'}` : null,
    counts.waiting > 0 ? `${counts.waiting} waiting` : null,
    counts.notRecorded > 0 ? `${counts.notRecorded} not recorded` : null,
  ]
    .filter((part) => part !== null)
    .join(', ');
}

export function countWords(
  snapshot: PaqadHudSnapshot | null,
  columns = Number.POSITIVE_INFINITY,
): string {
  const narrow = columns < WIDE_COUNT_COLUMNS;
  const parts = countParts(decisionCounts(snapshot), narrow);
  if (parts === '') return COUNT_NONE;
  return narrow ? parts : `${COUNT_LABEL}${parts}`;
}

export function choicesOpen(snapshot: PaqadHudSnapshot | null): boolean {
  const { rating, notRecorded } = decisionCounts(snapshot);
  return rating + notRecorded > 0;
}
