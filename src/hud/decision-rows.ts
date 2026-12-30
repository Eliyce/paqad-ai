import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { PATHS } from '@/core/constants/paths.js';
import { STAR_BAR } from '@/decisions/scoring/lenses.js';
import { MAX_RETRIES } from '@/decisions/scoring/retries.js';
import { scoresMatchAnswers } from '@/decisions/scoring/score.js';
import type { PacketScores } from '@/decisions/scoring/types.js';

export const DECISION_ROW_QUESTION_CHARS = 80;

export type HudScoreState = 'rated' | 'unrated' | 'mismatch';
export type HudDecidedWho = 'ai' | 'human' | 'recorded';
export type HudWaitsWhy = 'sensitive' | 'below_bar';

export interface HudPendingDecision {
  id: string;
  category: string;
  question: string;
  at: string;
  file: string;
  lowest: number | null;
  score_state: HudScoreState;
  waits: string | null;
  readable: boolean;
}

export interface HudResolvedRow {
  id: string;
  question: string;
  chosen: string;
  who: HudDecidedWho;
  at: string;
  lowest: number | null;
  score_state: HudScoreState;
  review: string | null;
  file: string;
  readable: boolean;
}

export interface HudDecisions {
  pending: HudPendingDecision[];
  resolved: number;
  resolved_rows: HudResolvedRow[];
  elsewhere: number;
}

type Raw = Record<string, unknown>;

function rec(value: unknown): Raw | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Raw)
    : null;
}

function str(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

function shortQuestion(raw: Raw): string {
  const flat = (str(raw.question) ?? str(raw.title) ?? '').replace(/\s+/g, ' ');
  return flat.length > DECISION_ROW_QUESTION_CHARS
    ? `${flat.slice(0, DECISION_ROW_QUESTION_CHARS - 1).trimEnd()}\u2026`
    : flat;
}

function idOf(raw: Raw, file: string): string {
  return str(raw.id) ?? str(raw.decision_id) ?? file.replace(/\.json$/u, '');
}

function scoresOf(raw: Raw): PacketScores | null {
  const scores = rec(raw.scores);
  if (scores === null) return null;
  const entries = Object.values(scores);
  return entries.length > 0 && entries.every((entry) => rec(entry) !== null)
    ? (scores as unknown as PacketScores)
    : null;
}

function lowestFor(
  raw: Raw,
  optionKey: string | null,
): { lowest: number | null; state: HudScoreState } {
  const scores = scoresOf(raw);
  if (scores === null) return { lowest: null, state: 'unrated' };
  const every = Object.values(scores);
  const sound = every.every((option) => {
    try {
      return Array.isArray(option.lenses) && scoresMatchAnswers(option);
    } catch {
      return false;
    }
  });
  if (!sound) return { lowest: null, state: 'mismatch' };
  const option = optionKey === null ? undefined : scores[optionKey];
  return option === undefined
    ? { lowest: null, state: 'unrated' }
    : { lowest: option.stars, state: 'rated' };
}

function labelOf(raw: Raw, key: string | null): string {
  if (key === null) return '';
  const options = Array.isArray(raw.options) ? raw.options : [];
  const match = options.map(rec).find((option) => str(option?.option_key) === key);
  return str(match?.label) ?? key;
}

function chosenKey(raw: Raw): string | null {
  return str(raw.chosen) ?? str(rec(raw.human_response)?.chosen_option_key);
}

function whoOf(raw: Raw): HudDecidedWho {
  const kind = str(rec(raw.decided_by)?.kind);
  if (kind === 'ai') return 'ai';
  return kind === 'human' ? 'human' : 'recorded';
}

function waitsWhy(raw: Raw, auto: boolean): HudWaitsWhy | null {
  if (!auto) return null;
  if (rec(raw.sensitive)?.sensitive === true) return 'sensitive';
  const scores = scoresOf(raw);
  const retries = rec(raw.retries);
  const count = typeof retries?.count === 'number' ? retries.count : 0;
  if (scores === null || count < MAX_RETRIES) return null;
  const best = Math.max(...Object.values(scores).map((option) => option.stars));
  return best < STAR_BAR ? 'below_bar' : null;
}

function recommendedKey(raw: Raw): string | null {
  return str(raw.recommendation);
}

function readDir(projectRoot: string, relative: string): Array<{ file: string; raw: Raw | null }> {
  const dir = join(projectRoot, relative);
  if (!existsSync(dir)) return [];
  let files: string[];
  try {
    files = readdirSync(dir).filter((name) => name.endsWith('.json'));
  } catch {
    return [];
  }
  return files.sort().map((file) => {
    try {
      return { file, raw: rec(JSON.parse(readFileSync(join(dir, file), 'utf8'))) };
    } catch {
      return { file, raw: null };
    }
  });
}

export interface DecisionRowOptions {
  changeKey: string | null;
  auto: boolean;
}

export function buildDecisionRows(projectRoot: string, options: DecisionRowOptions): HudDecisions {
  const pending: HudPendingDecision[] = [];
  const resolvedRows: HudResolvedRow[] = [];
  let elsewhere = 0;
  for (const { file, raw } of readDir(projectRoot, PATHS.DECISIONS_PENDING_DIR)) {
    if (raw === null) {
      pending.push({
        id: file.replace(/\.json$/u, ''),
        category: 'unknown',
        question: '',
        at: '',
        file,
        lowest: null,
        score_state: 'unrated',
        waits: null,
        readable: false,
      });
      continue;
    }
    if (options.changeKey === null || raw.change !== options.changeKey) {
      elsewhere += 1;
      continue;
    }
    const key = recommendedKey(raw);
    const { lowest, state } = lowestFor(raw, key);
    pending.push({
      id: idOf(raw, file),
      category: str(raw.category) ?? 'unknown',
      question: shortQuestion(raw),
      at: str(raw.created_at) ?? '',
      file,
      lowest,
      score_state: state,
      waits: waitsWhy(raw, options.auto),
      readable: true,
    });
  }
  pending.sort((a, b) => a.at.localeCompare(b.at));
  for (const { file, raw } of readDir(projectRoot, PATHS.DECISIONS_RESOLVED_DIR)) {
    if (raw === null) {
      resolvedRows.push({
        id: file.replace(/\.json$/u, ''),
        question: '',
        chosen: '',
        who: 'recorded',
        at: '',
        lowest: null,
        score_state: 'unrated',
        review: null,
        file,
        readable: false,
      });
      continue;
    }
    if (options.changeKey === null || raw.change !== options.changeKey) continue;
    const key = chosenKey(raw);
    const { lowest, state } = lowestFor(raw, key);
    const who = whoOf(raw);
    resolvedRows.push({
      id: idOf(raw, file),
      question: shortQuestion(raw),
      chosen: labelOf(raw, key),
      who,
      at:
        str(raw.resolved_at) ??
        str(rec(raw.human_response)?.responded_at) ??
        str(raw.created_at) ??
        '',
      lowest,
      score_state: state,
      review: who === 'ai' ? (str(raw.review) ?? 'not reviewed') : null,
      file,
      readable: true,
    });
  }
  resolvedRows.sort((a, b) => b.at.localeCompare(a.at));
  return { pending, resolved: resolvedRows.length, resolved_rows: resolvedRows, elsewhere };
}
