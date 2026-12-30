import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { PATHS } from '@/core/constants/paths.js';
import { isStrictDecisionId } from '@/planning/decision-packet.js';

import { LENS_VERSION } from './lenses.js';
import type { ScoreCheck } from './types.js';

export const MAX_REFUSED_ATTEMPTS = 3;

export const UNSCORED_CATEGORIES: readonly string[] = ['fix.proof_method', 'delivery.open_pr'];

export function isUnscoredCategory(category: string): boolean {
  return UNSCORED_CATEGORIES.includes(category) || category.startsWith('authoring.');
}

export function scoreCheckOnOpen(category: string, scored: boolean): ScoreCheck | null {
  if (!scored || isUnscoredCategory(category)) return null;
  return { status: 'required', lens_version: LENS_VERSION };
}

export function scoreCheckRefusal(id: string): string {
  return `This question must be rated before it is answered. Run paqad-ai decision score ${id} <file> with your yes or no answers, a reason and evidence for every lens.`;
}

export function notRatedLine(check: ScoreCheck | undefined): string | null {
  if (check?.status !== 'done' || check.not_rated === undefined) return null;
  return `Not rated: ${check.not_rated}`;
}

export function assertScoreCheckDone(projectRoot: string, id: string): void {
  if (!isStrictDecisionId(id)) return;
  const path = join(projectRoot, PATHS.DECISIONS_PENDING_DIR, `${id}.json`);
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    return;
  }
  const stored = JSON.parse(text) as { score_check?: ScoreCheck };
  if (stored.score_check?.status === 'required') throw new Error(scoreCheckRefusal(id));
}
