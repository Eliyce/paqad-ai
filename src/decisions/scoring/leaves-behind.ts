import { ScoringRefusal } from './score.js';
import {
  LEFT_BEHIND_KINDS,
  type CheckAnswer,
  type LeavesBehindInput,
  type LeftBehindCounts,
  type PacketLeavesBehindEntry,
} from './types.js';

function emptyCounts(): LeftBehindCounts {
  return { files: 0, public_functions: 0, settings: 0, packages: 0, jobs: 0 };
}

function cleanCounts(
  option: string,
  side: string,
  counts: Partial<LeftBehindCounts> | undefined,
): LeftBehindCounts {
  const clean = emptyCounts();
  for (const [key, value] of Object.entries(counts ?? {})) {
    if (!(LEFT_BEHIND_KINDS as readonly string[]).includes(key)) {
      throw new ScoringRefusal(
        `Option ${option} counts "${key}" as ${side}. Only files, public functions, settings, packages and jobs are counted. Tests and docs are not.`,
      );
    }
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
      throw new ScoringRefusal(
        `Option ${option} ${side} ${key} must be a whole number, 0 or more.`,
      );
    }
    clean[key as keyof LeftBehindCounts] = value;
  }
  return clean;
}

function total(counts: LeftBehindCounts): number {
  return LEFT_BEHIND_KINDS.reduce((sum, kind) => sum + counts[kind], 0);
}

export function countLeavesBehind(
  option: string,
  input: LeavesBehindInput | undefined,
): PacketLeavesBehindEntry {
  const added = cleanCounts(option, 'added', input?.added);
  const removed = cleanCounts(option, 'removed', input?.removed);
  return { added, removed, net: total(added) - total(removed) };
}

export interface FullJobEntry {
  option_key: string;
  net: number;
  fullJob: boolean;
}

export function scriptAnswerForLessBehind(
  optionKey: string,
  entries: readonly FullJobEntry[],
): CheckAnswer {
  const own = entries.find((entry) => entry.option_key === optionKey);
  if (own === undefined) return 'unknown';
  const leaner = entries.some(
    (entry) => entry.option_key !== optionKey && entry.fullJob && entry.net < own.net,
  );
  return leaner ? 'no' : 'yes';
}
