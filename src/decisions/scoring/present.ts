import { currentDisplayName } from '@/bundle/current.js';

import { READABLE_LENSES, STAR_BAR, lensByNumber } from './lenses.js';
import { OPTION_NAME_MAX, QUESTION_MAX, STAR_LINE_TEXT_MAX, lengthOf, starLine } from './limits.js';
import { recommendedByLabel, smallTag } from './recommended-by.js';
import { MAX_RETRIES } from './retries.js';
import { weakestLens } from './score.js';
import type { PacketRetries, PacketScores } from './types.js';

export const CARD_ROW_LIMIT = 5;
export const MEETS_EVERY_CHECK = 'Meets every check';
export const BELOW_THE_BAR = 'Below the bar.';
export const FIXED_RULE_NOTE = 'Fixed rule, not rated';

export interface PresentOption {
  option_key: string;
  label: string;
  trade_off?: string;
}

export interface PresentPacket {
  title?: string;
  question?: string;
  options: PresentOption[];
  recommendation?: string | null;
  scores?: PacketScores;
  retries?: PacketRetries;
  fixed?: boolean;
}

export interface PresentContext {
  displayName?: string;
  auto?: boolean;
}

export interface PresentedOption {
  option_key: string;
  name: string;
  line?: string;
}

export interface Presented {
  question: string;
  options: PresentedOption[];
  header?: string;
  card?: string[];
  table?: string[];
  tag?: string;
  note?: string;
}

function clip(text: string, limit: number): string {
  const points = Array.from(text);
  return points.length <= limit ? text : `${points.slice(0, limit - 1).join('')}\u2026`;
}

export function differingLenses(scores: PacketScores): number[] {
  const options = Object.values(scores);
  return READABLE_LENSES.map((lens) => lens.number).filter((number) => {
    const seen = new Set(
      options.map((option) => {
        const entry = option.lenses.find((item) => item.lens === number);
        return entry && entry.applicable ? String(entry.score) : 'n/a';
      }),
    );
    return seen.size > 1;
  });
}

function weakLine(scores: PacketScores, key: string): string {
  const option = scores[key];
  const weakest = weakestLens(option);
  const base =
    (weakest?.score ?? 5) < 5 ? (weakest?.short ?? MEETS_EVERY_CHECK) : MEETS_EVERY_CHECK;
  const text = option.stars < STAR_BAR ? `${BELOW_THE_BAR} ${base}` : base;
  return clip(text, STAR_LINE_TEXT_MAX);
}

export function recommendationState(packet: PresentPacket): 'recommended' | 'best' | 'none' {
  const key = packet.recommendation;
  if (!key || !packet.scores?.[key]) return 'none';
  if (packet.scores[key].stars >= STAR_BAR) return 'recommended';
  return (packet.retries?.count ?? 0) >= MAX_RETRIES ? 'best' : 'none';
}

export function presentRated(
  packet: PresentPacket,
  context: PresentContext = {},
): Presented | null {
  const scores = packet.scores;
  if (!scores) return null;
  const name = context.displayName ?? currentDisplayName();
  const state = recommendationState(packet);
  const ordered = [...packet.options].sort((a, b) => {
    if (a.option_key === packet.recommendation) return -1;
    if (b.option_key === packet.recommendation) return 1;
    return 0;
  });
  const options = ordered.map((option) => {
    const first = option.option_key === packet.recommendation;
    const suffix =
      first && state === 'recommended'
        ? ` (${recommendedByLabel(name)})`
        : first && state === 'best'
          ? ' (best of these)'
          : '';
    return {
      option_key: option.option_key,
      name: `${clip(option.label, OPTION_NAME_MAX)}${suffix}`,
      line: scores[option.option_key]
        ? starLine(scores[option.option_key].stars, weakLine(scores, option.option_key))
        : undefined,
    };
  });
  const differing = differingLenses(scores);
  const rated = READABLE_LENSES.filter((lens) =>
    Object.values(scores).some((option) =>
      option.lenses.some((entry) => entry.lens === lens.number && entry.applicable),
    ),
  ).length;
  const retries = packet.retries?.count ?? 0;
  const header =
    retries > 0
      ? `\u25b8 ${name} rated these on ${rated} points after ${retries} retries. They differ on ${differing.length}.`
      : `\u25b8 ${name} rated these on ${rated} points. They differ on ${differing.length}.`;
  const tag = smallTag(name);
  return {
    question: clip(packet.title ?? packet.question ?? '', QUESTION_MAX),
    options,
    header,
    card: [header, ...cardRows(packet, differing)],
    table: tableRows(options),
    ...(tag !== null ? { tag } : {}),
  };
}

export function cardLensNumbers(scores: PacketScores, differing: number[]): number[] {
  const ranked = [...differing].sort((a, b) => spread(scores, b) - spread(scores, a) || a - b);
  return ranked.slice(0, CARD_ROW_LIMIT);
}

export function cardRows(packet: PresentPacket, differing: number[]): string[] {
  const scores = packet.scores as PacketScores;
  return cardLensNumbers(scores, differing).map((number) => {
    const cells = packet.options
      .filter((option) => scores[option.option_key])
      .map((option) => {
        const entry = scores[option.option_key].lenses.find((item) => item.lens === number);
        const value = entry && entry.applicable ? `${entry.score}/5` : 'not applicable';
        return `${clip(option.label, OPTION_NAME_MAX)} ${value}`;
      });
    return `${lensByNumber(number)?.name ?? `Lens ${number}`}: ${cells.join(' | ')}`;
  });
}

function spread(scores: PacketScores, lens: number): number {
  const values = Object.values(scores).map((option) => {
    const entry = option.lenses.find((item) => item.lens === lens);
    return entry && entry.applicable && entry.score !== null ? entry.score : 5;
  });
  return Math.max(...values) - Math.min(...values);
}

export function tableRows(options: readonly PresentedOption[]): string[] {
  const cell = (text: string): string => text.replace(/\|/g, '/');
  return [
    '| Option | Rating | Weakest point |',
    '|---|---|---|',
    ...options.map((option) => {
      const line = option.line ?? '';
      const stars = Array.from(line).slice(0, 5).join('');
      const rest = Array.from(line).slice(6).join('');
      return `| ${cell(option.name)} | ${stars} | ${cell(rest)} |`;
    }),
  ];
}

export function presentFixed(packet: PresentPacket, context: PresentContext = {}): Presented {
  const options = packet.options.map((option) => ({
    option_key: option.option_key,
    name:
      option.option_key === packet.recommendation ? `${option.label} (recommended)` : option.label,
  }));
  return {
    question: packet.title ?? packet.question ?? '',
    options,
    ...(context.auto === true && packet.recommendation ? { note: FIXED_RULE_NOTE } : {}),
  };
}

export function shownTextProblems(packet: PresentPacket): string[] {
  const problems: string[] = [];
  const question = packet.title ?? packet.question ?? '';
  if (lengthOf(question) > QUESTION_MAX) {
    problems.push(`question is ${lengthOf(question)} characters. The limit is ${QUESTION_MAX}.`);
  }
  packet.options.forEach((option, index) => {
    if (lengthOf(option.label) > OPTION_NAME_MAX) {
      problems.push(
        `options[${index}].name is ${lengthOf(option.label)} characters. The limit is ${OPTION_NAME_MAX}.`,
      );
    }
  });
  return problems;
}
