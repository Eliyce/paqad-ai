import { LENS_ORDER_FOR_TIES } from './lenses.js';
import type { OptionScore, PacketLeavesBehindEntry, UndoClass } from './types.js';

export interface RankableOption {
  option_key: string;
  score: OptionScore;
  leaves_behind?: PacketLeavesBehindEntry;
  undo_class?: UndoClass;
}

const UNDO_RANK: Record<UndoClass, number> = { easy: 0, costly: 1, cannot: 2 };
const UNKNOWN_UNDO = 1;

function lensScoreOf(option: RankableOption, lens: number): number | null {
  const found = option.score.lenses.find((entry) => entry.lens === lens);
  return found && found.applicable ? found.score : null;
}

export function compareOptions(left: RankableOption, right: RankableOption): number {
  if (left.score.stars !== right.score.stars) return right.score.stars - left.score.stars;
  if (left.score.missed_checks !== right.score.missed_checks) {
    return left.score.missed_checks - right.score.missed_checks;
  }
  const leftNet = left.leaves_behind?.net ?? 0;
  const rightNet = right.leaves_behind?.net ?? 0;
  if (leftNet !== rightNet) return leftNet - rightNet;
  const leftUndo = left.undo_class ? UNDO_RANK[left.undo_class] : UNKNOWN_UNDO;
  const rightUndo = right.undo_class ? UNDO_RANK[right.undo_class] : UNKNOWN_UNDO;
  if (leftUndo !== rightUndo) return leftUndo - rightUndo;
  for (const lens of LENS_ORDER_FOR_TIES) {
    const a = lensScoreOf(left, lens);
    const b = lensScoreOf(right, lens);
    if (a !== null && b !== null && a !== b) return b - a;
  }
  return left.option_key.localeCompare(right.option_key);
}

export function rankOptions<T extends RankableOption>(options: readonly T[]): T[] {
  return [...options].sort(compareOptions);
}

export function recommendedOption<T extends RankableOption>(options: readonly T[]): T | undefined {
  return rankOptions(options)[0];
}
