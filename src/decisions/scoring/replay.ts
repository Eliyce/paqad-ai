import { currentDisplayName } from '@/bundle/current.js';
import { READINESS_DECISION_TITLE } from '@/visual-evidence/readiness.js';
import { readResolvedPackets } from '@/planning/decision-precedents.js';
import { answerReusable } from '@/planning/decision-store.js';
import type { DecisionPacket } from '@/planning/decision-packet.js';

import { assertNoEffortArgument } from './effort-language.js';
import { countLeavesBehind, scriptAnswerForLessBehind } from './leaves-behind.js';
import { rankOptions, type RankableOption } from './order.js';
import { MAX_RETRIES } from './retries.js';
import { ScoringRefusal, scoreOption } from './score.js';
import { isUnscoredCategory } from './score-check-state.js';
import type { LensRatingInput, OptionRatingInput } from './types.js';

export const REPLAY_KEY_FILE = '.paqad/ledger/replay/key.json';
export const REPLAY_PER_KIND = 13;
export const ACCEPTED_GO_AT = 12;
export const OVERRULED_GO_AT = 6;
export const OVERRULED_NO_GO_AT = 3;

const SLICE_TITLE = /failed its gate after its last attempt/u;

export type ReplayKind = 'accepted' | 'overruled';

export interface ReplayOption {
  option_key: string;
  label: string;
}

export interface BlindCase {
  case_id: string;
  question: string;
  context: string;
  options: ReplayOption[];
  created_at: string;
}

export interface ReplayKeyEntry {
  case_id: string;
  kind: ReplayKind;
  chosen: string;
  old_recommendation: string;
}

export interface ReplayCases {
  cases: BlindCase[];
  key: ReplayKeyEntry[];
  short: Partial<Record<ReplayKind, number>>;
}

export interface ReplayRatings {
  cases: { case_id: string; options: OptionRatingInput[]; retries?: number }[];
}

export interface ReplayRow {
  case_id: string;
  kind: ReplayKind;
  picked: string | null;
  chosen: string;
  matched: boolean;
  retries: number;
  note?: string;
}

export type Standing = 'meets the go line' | 'at or under the no-go line' | 'in between';

export interface ReplayReport {
  rows: ReplayRow[];
  accepted: { matched: number; total: number; standing: Standing };
  overruled: { matched: number; total: number; standing: Standing };
  retries: { total: number; cases_retried: number; most: number };
  table: string[];
}

function eligible(packet: DecisionPacket): boolean {
  if (packet.status !== 'resolved' || !packet.human_response?.chosen_option_key) return false;
  if (!packet.recommendation) return false;
  if (isUnscoredCategory(packet.category)) return false;
  return true;
}

function fixedTitle(question: string): boolean {
  return question === READINESS_DECISION_TITLE || SLICE_TITLE.test(question);
}

export function extractReplayCases(projectRoot: string): ReplayCases {
  const reusable = answerReusable(projectRoot);
  const packets = readResolvedPackets(projectRoot)
    .filter((packet) => reusable(packet) && !fixedTitle(packet.question))
    .filter((packet) => eligible({ ...packet }))
    .sort((left, right) => right.decision_id.localeCompare(left.decision_id));
  const picked = new Map<ReplayKind, DecisionPacket[]>([
    ['accepted', []],
    ['overruled', []],
  ]);
  for (const packet of packets) {
    const kind: ReplayKind =
      packet.human_response!.chosen_option_key === packet.recommendation ? 'accepted' : 'overruled';
    const list = picked.get(kind)!;
    if (list.length < REPLAY_PER_KIND) list.push(packet);
  }
  const chosen = [...picked.get('accepted')!, ...picked.get('overruled')!];
  const short: ReplayCases['short'] = {};
  for (const kind of ['accepted', 'overruled'] as const) {
    const count = picked.get(kind)!.length;
    if (count < REPLAY_PER_KIND) short[kind] = count;
  }
  return {
    cases: chosen.map((packet) => ({
      case_id: packet.decision_id,
      question: packet.question,
      context: packet.context,
      options: packet.options.map((option) => ({
        option_key: option.option_key,
        label: option.label,
      })),
      created_at: packet.created_at,
    })),
    key: chosen.map((packet) => ({
      case_id: packet.decision_id,
      kind:
        packet.human_response!.chosen_option_key === packet.recommendation
          ? 'accepted'
          : 'overruled',
      chosen: packet.human_response!.chosen_option_key!,
      old_recommendation: packet.recommendation!,
    })),
    short,
  };
}

function cleanedLenses(lenses: LensRatingInput[]): LensRatingInput[] {
  return lenses.map((lens) => {
    assertNoEffortArgument(`lens ${lens.lens} reason`, String(lens.reason ?? ''));
    return lens;
  });
}

export function pickForCase(options: readonly OptionRatingInput[]): string {
  const counts = new Map(
    options.map((option) => [
      option.option_key,
      countLeavesBehind(option.option_key, option.leaves_behind),
    ]),
  );
  const entries = options.map((option) => ({
    option_key: option.option_key,
    net: counts.get(option.option_key)!.net,
    fullJob: option.lenses.find((lens) => lens.lens === 1)?.answers?.[0] === 'yes',
  }));
  const rankable: RankableOption[] = options.map((option) => ({
    option_key: option.option_key,
    score: scoreOption(
      cleanedLenses(option.lenses),
      scriptAnswerForLessBehind(option.option_key, entries),
    ),
    leaves_behind: counts.get(option.option_key),
    undo_class: option.undo_class,
  }));
  return rankOptions(rankable)[0].option_key;
}

function standingFor(matched: number, goAt: number, noGoAt: number): Standing {
  if (matched >= goAt) return 'meets the go line';
  if (matched <= noGoAt) return 'at or under the no-go line';
  return 'in between';
}

export function runReplay(ratings: ReplayRatings, key: readonly ReplayKeyEntry[]): ReplayReport {
  const byCase = new Map(ratings.cases.map((entry) => [entry.case_id, entry.options]));
  const retriesOf = new Map(ratings.cases.map((entry) => [entry.case_id, entry.retries ?? 0]));
  const rows: ReplayRow[] = key.map((entry) => {
    const options = byCase.get(entry.case_id);
    const retries = retriesOf.get(entry.case_id) ?? 0;
    if (!Number.isInteger(retries) || retries < 0 || retries > MAX_RETRIES) {
      return {
        case_id: entry.case_id,
        kind: entry.kind,
        picked: null,
        chosen: entry.chosen,
        matched: false,
        retries: 0,
        note: `retries must be a whole number from 0 to ${MAX_RETRIES}.`,
      };
    }
    if (!options) {
      return {
        case_id: entry.case_id,
        kind: entry.kind,
        picked: null,
        chosen: entry.chosen,
        matched: false,
        retries,
        note: 'no rating given',
      };
    }
    try {
      const picked = pickForCase(options);
      return {
        case_id: entry.case_id,
        kind: entry.kind,
        picked,
        chosen: entry.chosen,
        matched: picked === entry.chosen,
        retries,
      };
    } catch (error) {
      if (!(error instanceof ScoringRefusal)) throw error;
      return {
        case_id: entry.case_id,
        kind: entry.kind,
        picked: null,
        chosen: entry.chosen,
        matched: false,
        retries,
        note: error.message,
      };
    }
  });
  const tally = (kind: ReplayKind) => {
    const of = rows.filter((row) => row.kind === kind);
    return { matched: of.filter((row) => row.matched).length, total: of.length };
  };
  const accepted = tally('accepted');
  const overruled = tally('overruled');
  const retried = rows.filter((row) => row.retries > 0);
  const report = {
    rows,
    retries: {
      total: rows.reduce((sum, row) => sum + row.retries, 0),
      cases_retried: retried.length,
      most: rows.reduce((most, row) => Math.max(most, row.retries), 0),
    },
    accepted: {
      ...accepted,
      standing: standingFor(accepted.matched, ACCEPTED_GO_AT, ACCEPTED_GO_AT - 1),
    },
    overruled: {
      ...overruled,
      standing: standingFor(overruled.matched, OVERRULED_GO_AT, OVERRULED_NO_GO_AT),
    },
  };
  return { ...report, table: replayTable(report) };
}

function replayTable(report: Omit<ReplayReport, 'table'>): string[] {
  const line = (label: string, side: ReplayReport['accepted'], go: string, noGo: string) =>
    `| ${label} | ${side.matched} of ${side.total} | ${go} | ${noGo} | ${side.standing} |`;
  return [
    '| Group | The owner\u2019s answer picked | Go line | No-go line | Standing |',
    '|---|---|---|---|---|',
    line(
      'Accepted',
      report.accepted,
      `${ACCEPTED_GO_AT} or more of ${REPLAY_PER_KIND}`,
      `${ACCEPTED_GO_AT - 1} or fewer`,
    ),
    line(
      'Overruled',
      report.overruled,
      `${OVERRULED_GO_AT} or more of ${REPLAY_PER_KIND}`,
      `${OVERRULED_NO_GO_AT} or fewer`,
    ),
    '',
    `Retries: ${report.retries.total} in total across ${report.retries.cases_retried} cases, at most ${report.retries.most} for one case (the limit is ${MAX_RETRIES}).`,
    'Between the lines, change the checks and run the replay again.',
    `This table counts matches. The owner reads it and calls go or no-go. ${currentDisplayName()} never calls a go.`,
  ];
}
