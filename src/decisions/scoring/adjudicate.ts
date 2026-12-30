import { currentDisplayName } from '@/bundle/current.js';
import {
  readPendingContractPacket,
  writePendingContractPacket,
  type PendingContractDecision,
} from '@/decisions/authoring.js';

import { checkEvidence, sanitizeAgentText } from './evidence.js';
import { assertNoEffortArgument } from './effort-language.js';
import { STAR_BAR, SCRIPT_ANSWERED_CHECK, lensByNumber } from './lenses.js';
import { rankOptions, type RankableOption } from './order.js';
import { withPacketLock } from './packet-lock.js';
import { retryStatus, type RetryStatus } from './retries.js';
import { recommendedByLabel } from './recommended-by.js';
import {
  ScoringRefusal,
  lensScoreFor,
  missedChecksFor,
  summarize,
  weakestPointText,
} from './score.js';
import { evaluateSensitive } from './sensitive.js';
import type { AdjudicationFlip, LensScore, OptionScore, PacketScores } from './types.js';

const FORBIDDEN_KEYS = new Set([
  'pick',
  'picked',
  'choose',
  'chosen',
  'recommendation',
  'recommended',
  'score',
  'scores',
  'stars',
  'answers',
  'to',
  'set',
  'yes',
]);

export interface AdjudicationFile {
  adjudicator: { agent: string; model?: string };
  flips: { option_key: string; lens: number; check: string; why: string; evidence?: unknown }[];
}

export type AdjudicationNext = 'take-pick' | 'improve' | 'person';

export interface AdjudicationOutcome {
  id: string;
  flips: number;
  recommendation: string;
  stars: number;
  next: AdjudicationNext;
  retry: RetryStatus;
}

function assertNoForbidden(value: unknown, path: string): void {
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertNoForbidden(item, `${path}[${index}]`));
    return;
  }
  if (typeof value !== 'object' || value === null) return;
  for (const [key, item] of Object.entries(value)) {
    if (FORBIDDEN_KEYS.has(key)) {
      throw new ScoringRefusal(
        `${path}.${key} is not allowed. The Adjudicator only lowers a yes to a no. It never adds a yes, picks an option or writes a score.`,
      );
    }
    assertNoForbidden(item, `${path}.${key}`);
  }
}

function parseFile(raw: unknown): AdjudicationFile {
  if (typeof raw !== 'object' || raw === null) {
    throw new ScoringRefusal('The adjudication file must be an object.');
  }
  const file = raw as Partial<AdjudicationFile>;
  const agent = file.adjudicator?.agent;
  if (typeof agent !== 'string' || agent.trim() === '') {
    throw new ScoringRefusal('The adjudication file must name its adjudicator agent.');
  }
  if (!Array.isArray(file.flips)) {
    throw new ScoringRefusal(
      'The adjudication file needs a flips list, empty when nothing is struck.',
    );
  }
  return file as AdjudicationFile;
}

function assertNotTheRater(packet: PendingContractDecision, agentId: string | undefined): void {
  const id = agentId?.trim();
  if (!id) return;
  const earlier = [
    packet.opened_by,
    packet.score_check?.rated_by,
    ...(packet.retries?.improvers ?? []),
    ...(packet.retries?.raters ?? []),
    packet.improvement?.agent,
  ];
  if (earlier.includes(id)) {
    throw new ScoringRefusal(
      'The Adjudicator raised, improved or rated this question itself. A different agent has to check it.',
    );
  }
}

function checkPosition(check: string, lens: number): number {
  const match = /^(\d+)\.(\d)$/.exec(check);
  if (!match || Number(match[1]) !== lens) {
    throw new ScoringRefusal(`check "${check}" is not a check of lens ${lens}.`);
  }
  return Number(match[2]) - 1;
}

function lowered(
  packet: PendingContractDecision,
  scores: PacketScores,
  file: AdjudicationFile,
  projectRoot: string,
): { scores: PacketScores; flips: AdjudicationFlip[] } {
  const next: PacketScores = JSON.parse(JSON.stringify(scores)) as PacketScores;
  const flips: AdjudicationFlip[] = [];
  const seen = new Set<string>();
  file.flips.forEach((flip, index) => {
    const field = `flips[${index}]`;
    const option = next[flip.option_key];
    if (!option)
      throw new ScoringRefusal(`${field}: option ${String(flip.option_key)} is not rated.`);
    const lens = lensByNumber(flip.lens);
    const position = checkPosition(String(flip.check), flip.lens);
    if (!lens) throw new ScoringRefusal(`${field}: lens ${String(flip.lens)} does not exist.`);
    if (String(flip.check) === SCRIPT_ANSWERED_CHECK) {
      throw new ScoringRefusal(
        `${field}: check ${SCRIPT_ANSWERED_CHECK} is answered by the script.`,
      );
    }
    const key = `${flip.option_key}:${flip.check}`;
    if (seen.has(key)) throw new ScoringRefusal(`${field}: ${flip.check} is struck twice.`);
    seen.add(key);
    const entry = option.lenses.find((item) => item.lens === flip.lens);
    if (!entry || !entry.applicable) {
      throw new ScoringRefusal(`${field}: lens ${flip.lens} of ${flip.option_key} does not apply.`);
    }
    if (entry.answers[position] !== 'yes') {
      throw new ScoringRefusal(
        `${field}: check ${flip.check} of ${flip.option_key} is not a yes, so there is nothing to lower. The Adjudicator never adds a yes.`,
      );
    }
    const why = sanitizeAgentText(String(flip.why ?? ''));
    if (why === '') throw new ScoringRefusal(`${field}: a strike needs a reason.`);
    assertNoEffortArgument(`${field}.why`, why);
    if (flip.evidence !== undefined) checkEvidence(projectRoot, `${field}.evidence`, flip.evidence);
    entry.answers = entry.answers.map((answer, at) => (at === position ? 'no' : answer));
    entry.score = lensScoreFor(lens, entry.answers);
    entry.missed = missedChecksFor(lens, entry.answers);
    flips.push({ option_key: flip.option_key, lens: flip.lens, check: String(flip.check), why });
  });
  void packet;
  return {
    scores: Object.fromEntries(
      Object.entries(next).map(([key, option]) => [key, summarize(option.lenses as LensScore[])]),
    ) as Record<string, OptionScore>,
    flips,
  };
}

export function adjudicate(
  projectRoot: string,
  id: string,
  raw: unknown,
  options: { agentId?: string | undefined; displayName?: string; now?: () => Date } = {},
): AdjudicationOutcome {
  return withPacketLock(projectRoot, id, () => adjudicateLocked(projectRoot, id, raw, options));
}

function adjudicateLocked(
  projectRoot: string,
  id: string,
  raw: unknown,
  options: { agentId?: string | undefined; displayName?: string; now?: () => Date },
): AdjudicationOutcome {
  const packet = readPendingContractPacket(projectRoot, id);
  if (packet === null || !packet.scores) {
    throw new Error(`Pending decision ${id} is not found or has no rating to check.`);
  }
  assertNoForbidden(raw, 'file');
  const file = parseFile(raw);
  const adjudicatorId = (options.agentId ?? process.env.SE_AGENT_ID)?.trim();
  assertNotTheRater(packet, adjudicatorId);
  const adjudicatorUnproven = !adjudicatorId;
  const { scores, flips } = lowered(packet, packet.scores, file, projectRoot);

  const rankable: RankableOption[] = Object.keys(scores).map((key) => ({
    option_key: key,
    score: scores[key],
    leaves_behind: packet.leaves_behind?.[key],
    undo_class: packet.undo_class?.by_option?.[key],
  }));
  const order = new Map(packet.options.map((entry, index) => [entry.option_key, index]));
  const ranked =
    flips.length === 0 && rankable.every((entry) => order.has(entry.option_key))
      ? [...rankable].sort((a, b) => order.get(a.option_key)! - order.get(b.option_key)!)
      : rankOptions(rankable);
  const best = ranked[0];
  const bestUndo = best.undo_class ?? packet.undo_class?.class;
  const retry = retryStatus(scores, packet.retries);
  const sensitive = evaluateSensitive(
    {
      category: packet.category,
      undoClass: bestUndo,
      scores,
      pickedKey: best.option_key,
    },
    packet.sensitive,
  );
  const stars = best.score.stars;
  const weakest = weakestPointText(best.score);
  const name = options.displayName ?? currentDisplayName();
  const next: AdjudicationNext =
    stars >= STAR_BAR && !sensitive.sensitive
      ? 'take-pick'
      : retry.needsRetry
        ? 'improve'
        : 'person';
  const updated: PendingContractDecision = {
    ...packet,
    scores,
    options: ranked.map((entry) => {
      const existing = packet.options.find((item) => item.option_key === entry.option_key)!;
      return { ...existing, trade_off: weakestPointText(entry.score) };
    }),
    ...(adjudicatorUnproven
      ? {
          retries: {
            ...(packet.retries ?? { count: 0, rounds: [], replaced: [] }),
            independence: {
              independent: false,
              reasons: [
                ...(packet.retries?.independence?.reasons ?? []),
                'The Adjudicator had no agent id, so it could not be proven to be a different agent.',
              ],
            },
          },
        }
      : {}),
    ...(packet.undo_class && best.undo_class
      ? { undo_class: { ...packet.undo_class, class: best.undo_class } }
      : {}),
    recommendation: best.option_key,
    recommendation_text:
      stars >= STAR_BAR
        ? `${recommendedByLabel(name)}: ${weakest}`
        : `Best of these at ${stars} of 5 stars after ${packet.retries?.count ?? 0} retries: ${weakest}`,
    sensitive,
    adjudication: {
      status: 'done',
      agent: file.adjudicator.agent.trim(),
      ...(file.adjudicator.model ? { model: file.adjudicator.model } : {}),
      flips,
      at: (options.now ?? (() => new Date()))().toISOString(),
    },
  };
  writePendingContractPacket(projectRoot, updated);
  return { id, flips: flips.length, recommendation: best.option_key, stars, next, retry };
}
