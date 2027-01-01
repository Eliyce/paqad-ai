import { currentDisplayName } from '@/bundle/current.js';
import {
  readPendingContractPacket,
  writePendingContractPacket,
  type ContractDecisionOption,
  type PendingContractDecision,
} from '@/decisions/authoring.js';
import { provenAgentId } from '@/decisions/rating-agents.js';
import { DECISION_CATEGORY_DEFAULTS, type DecisionCategory } from '@/planning/decision-packet.js';

import { agentRoles, withIndependence } from './agent-roles.js';
import { checkEvidence, sanitizeAgentText } from './evidence.js';
import { STAR_LINE_TEXT_MAX, assertWithin } from './limits.js';
import { assertNoEffortArgument } from './effort-language.js';
import { countLeavesBehind, scriptAnswerForLessBehind } from './leaves-behind.js';
import { LENS_VERSION, STAR_BAR } from './lenses.js';
import { rankOptions, type RankableOption } from './order.js';
import { resultingOptions } from './improvement.js';
import { withPacketLock } from './packet-lock.js';
import { canRateAgain } from './rate-again.js';
import { firstRound, nextRound, replaceRound, retryStatus, type RetryStatus } from './retries.js';
import { recommendedByLabel } from './recommended-by.js';
import { nextStepFields, type NextStep } from './road.js';
import { MAX_REFUSED_ATTEMPTS, isUnscoredCategory } from './score-check-state.js';
import { NotYetRefusal, ScoringRefusal, scoreOption, weakestPointText } from './score.js';
import { evaluateSensitive } from './sensitive.js';
import type {
  LensRatingInput,
  OptionRatingInput,
  PacketLeavesBehind,
  PacketRetries,
  PacketScores,
  PacketUndoClass,
  ReplacedOptionInput,
  ScoreFileInput,
  UndoClass,
} from './types.js';
import { UNDO_CLASSES } from './types.js';

export { recommendedByLabel, recommendedSuffix, smallTag } from './recommended-by.js';
export {
  MAX_REFUSED_ATTEMPTS,
  assertScoreCheckDone,
  notRatedLine,
  scoreCheckOnOpen,
  scoreCheckRefusal,
} from './score-check-state.js';

class MissingIdRefusal extends NotYetRefusal {
  constructor(message: string) {
    super(message);
    this.name = 'MissingIdRefusal';
  }
}

const MIN_OPTIONS = 2;
const MAX_OPTIONS = 5;
const SENSITIVE_FLAG_MAX = 200;

const AGENT_SUPPLIED_KEYS = new Set([
  'score',
  'scores',
  'stars',
  'star',
  'rating',
  'recommendation',
  'recommendation_reason',
  'recommended',
  'ranking',
  'rank',
  'total',
  'lowest',
  'lowest_lens',
  'weakest',
  'best',
  'winner',
  'sensitive',
  'retries',
  'decided_by',
  'review',
]);

export interface ScoreOutcome {
  id: string;
  rated: boolean;
  not_rated?: string;
  recommendation?: string;
  options?: { option_key: string; stars: number; weakest: string }[];
  retry?: RetryStatus;
  sensitive?: boolean;
  next_step?: NextStep;
}

export interface ScoreOptions {
  displayName?: string;
}

function walk(
  value: unknown,
  visit: (key: string | null, item: unknown, path: string) => void,
  path = '',
): void {
  if (Array.isArray(value)) {
    value.forEach((item, index) => walk(item, visit, `${path}[${index}]`));
    return;
  }
  if (typeof value === 'object' && value !== null) {
    for (const [key, item] of Object.entries(value)) {
      const here = path === '' ? key : `${path}.${key}`;
      visit(key, item, here);
      walk(item, visit, here);
    }
    return;
  }
  visit(null, value, path);
}

export function assertAgentSuppliedNothing(raw: unknown, displayName: string): void {
  const own = new RegExp(
    `recommended\\s+by\\s+(?:${escapeRegExp(currentDisplayName())}|${escapeRegExp(displayName)})`,
    'i',
  );
  walk(raw, (key, item, path) => {
    if (key !== null && AGENT_SUPPLIED_KEYS.has(key)) {
      throw new ScoringRefusal(
        `${path} is a score, a recommendation or a flag only the script writes. Agents give only yes or no answers, a reason and evidence.`,
      );
    }
    if (key === null && typeof item === 'string' && own.test(item)) {
      throw new ScoringRefusal(
        `${path} writes "Recommended by" in the agent's own text. Only the script writes that line.`,
      );
    }
  });
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function plainText(field: string, value: unknown): string {
  if (typeof value !== 'string' || value.trim() === '')
    throw new ScoringRefusal(`${field} is missing.`);
  const clean = sanitizeAgentText(value);
  if (clean === '') throw new ScoringRefusal(`${field} is empty once markup is removed.`);
  assertNoEffortArgument(field, clean);
  return clean;
}

function textList(field: string, value: unknown): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new ScoringRefusal(`${field} must be a list of text.`);
  return value.map((item, index) => plainText(`${field}[${index}]`, item));
}

function shortText(field: string, value: unknown): string {
  const text = plainText(field, value);
  assertWithin(field, text, STAR_LINE_TEXT_MAX);
  return text;
}

function cleanLens(projectRoot: string, field: string, raw: unknown): LensRatingInput {
  if (typeof raw !== 'object' || raw === null)
    throw new ScoringRefusal(`${field} must be an object.`);
  const lens = raw as LensRatingInput;
  const evidence = lens.evidence;
  if (evidence !== undefined && !Array.isArray(evidence)) {
    throw new ScoringRefusal(`${field}.evidence must be a list of pointers.`);
  }
  return {
    lens: lens.lens,
    ...(lens.applicable === false ? { applicable: false } : {}),
    ...(lens.answers !== undefined ? { answers: lens.answers } : {}),
    reason: plainText(`${field}.reason`, lens.reason),
    ...(lens.short !== undefined ? { short: shortText(`${field}.short`, lens.short) } : {}),
    evidence: (evidence ?? []).map((pointer, index) =>
      checkEvidence(projectRoot, `${field}.evidence[${index}]`, pointer),
    ),
  };
}

function parseFile(raw: unknown): ScoreFileInput {
  if (typeof raw !== 'object' || raw === null || !Array.isArray((raw as ScoreFileInput).options)) {
    throw new ScoringRefusal('The score file must be an object with an options list.');
  }
  return raw as ScoreFileInput;
}

function undoFor(
  category: string,
  option: OptionRatingInput,
): { class: UndoClass; stated: boolean } {
  if (option.undo_class !== undefined) {
    if (!UNDO_CLASSES.includes(option.undo_class)) {
      throw new ScoringRefusal(
        `Option ${option.option_key} undo_class must be easy, costly or cannot.`,
      );
    }
    return { class: option.undo_class, stated: true };
  }
  const reversibility = DECISION_CATEGORY_DEFAULTS[category as DecisionCategory]?.reversibility;
  return { class: reversibility === 'easy' ? 'easy' : 'costly', stated: false };
}

function assertNotAnotherRole(packet: PendingContractDecision): void {
  const claimed = process.env.SE_AGENT_ID?.trim();
  if (!claimed || packet.improvement?.solo === true) return;
  const { raised, improved, checked } = agentRoles(packet);
  if ([...raised, ...improved, ...checked].includes(claimed)) {
    throw new NotYetRefusal(
      'This question cannot be rated by this agent. A different agent has to rate it.',
    );
  }
}

const RATE_AGAIN_NEXT = 'Start a new paqad-assessor, so the start hook gives it an id.';

function assertMayRateAgain(packet: PendingContractDecision, raterId: string | undefined): void {
  if (!raterId) {
    throw new MissingIdRefusal(
      (packet.retries?.refused_without_id ?? 0) + 1 >= MAX_REFUSED_ATTEMPTS
        ? 'This question cannot be rated without a recorded agent id. That was the last try, so a person answers it.'
        : `This question cannot be rated without a recorded agent id. ${RATE_AGAIN_NEXT}`,
    );
  }
  if (agentRoles(packet).rated.includes(raterId)) {
    throw new NotYetRefusal(
      `This question cannot be rated by this agent. A different agent has to rate it.`,
    );
  }
}

function assertMayRate(packet: PendingContractDecision): void {
  const status = retryStatus(packet.scores, packet.retries);
  if (status.belowBar.length === 0) {
    throw new NotYetRefusal('This question cannot be rated now. The rating stays as it is.');
  }
  if (status.exhausted) {
    throw new NotYetRefusal('This question cannot be rated now. The rating stays as it is.');
  }
  if (packet.improvement?.status !== 'waiting') {
    throw new NotYetRefusal('This question cannot be rated now. The rating stays as it is.');
  }
}

function withAgents(
  packet: PendingContractDecision,
  retries: PacketRetries,
  raterId: string | undefined,
): PacketRetries {
  const improvement = packet.improvement;
  return {
    ...retries,
    improvers: [...(retries.improvers ?? []), ...(improvement?.agent ? [improvement.agent] : [])],
    raters: [...new Set([...agentRoles(packet).rated, ...(raterId ? [raterId] : [])])],
    ...(improvement?.solo === true ? { solo: true as const } : {}),
  };
}

function applyRating(
  projectRoot: string,
  packet: PendingContractDecision,
  file: ScoreFileInput,
  displayName: string,
): PendingContractDecision {
  const inputs = file.options;
  if (inputs.length < MIN_OPTIONS || inputs.length > MAX_OPTIONS) {
    throw new ScoringRefusal(`A rating covers ${MIN_OPTIONS} to ${MAX_OPTIONS} options.`);
  }
  const seen = new Set<string>();
  const known = new Map(packet.options.map((entry) => [entry.option_key, entry]));
  const retrying = packet.scores !== undefined;
  const improvement = packet.improvement;
  const resulting = resultingOptions(packet.options, retrying ? improvement : undefined);
  const wanted = new Set(resulting.map((entry) => entry.option_key));
  const raterId = provenAgentId(projectRoot, 'assessor');
  assertNotAnotherRole(packet);
  const again = canRateAgain(projectRoot, packet);
  if (again) assertMayRateAgain(packet, raterId);
  else if (retrying) assertMayRate(packet);
  for (const input of inputs) {
    if (typeof input.option_key !== 'string' || input.option_key.trim() === '') {
      throw new ScoringRefusal('An option in the rating has no option_key.');
    }
    if (seen.has(input.option_key))
      throw new ScoringRefusal(`Option ${input.option_key} is rated twice.`);
    seen.add(input.option_key);
    if (!wanted.has(input.option_key)) {
      throw new ScoringRefusal(`Option ${input.option_key} is not one of the question's options.`);
    }
  }
  const missing = resulting.filter((entry) => !seen.has(entry.option_key));
  if (missing.length > 0) {
    throw new ScoringRefusal(
      `Option ${missing.map((entry) => entry.option_key).join(', ')} has no rating.`,
    );
  }

  const cleaned = inputs.map((input, index) => {
    const field = `options[${index}]`;
    if (!Array.isArray(input.lenses)) throw new ScoringRefusal(`${field}.lenses must be a list.`);
    return {
      input,
      lenses: input.lenses.map((lens, lensIndex) =>
        cleanLens(projectRoot, `${field}.lenses[${lensIndex}]`, lens),
      ),
    };
  });

  const counts = new Map(
    cleaned.map((entry) => [
      entry.input.option_key,
      countLeavesBehind(entry.input.option_key, entry.input.leaves_behind),
    ]),
  );
  const fullJob = new Map(
    cleaned.map((entry) => [
      entry.input.option_key,
      entry.lenses.find((lens) => lens.lens === 1)?.answers?.[0] === 'yes',
    ]),
  );
  const entries = [...counts].map(([option_key, count]) => ({
    option_key,
    net: count.net,
    fullJob: fullJob.get(option_key) === true,
  }));
  const scores: PacketScores = {};
  for (const entry of cleaned) {
    const key = entry.input.option_key;
    const rated = scoreOption(entry.lenses, scriptAnswerForLessBehind(key, entries));
    for (const lens of rated.lenses) {
      if (lens.applicable && (lens.score ?? 5) < 5 && lens.short === undefined) {
        throw new ScoringRefusal(
          `options[${cleaned.indexOf(entry)}].lenses lens ${lens.lens} scores ${lens.score} and has no short line. Give "short": the weakest point in plain words, at most ${STAR_LINE_TEXT_MAX} characters.`,
        );
      }
    }
    scores[key] = rated;
  }

  const labels = new Map<string, string>(
    packet.options.map((entry) => [entry.option_key, entry.label]),
  );
  for (const entry of resulting) labels.set(entry.option_key, entry.label);
  const replaced: ReplacedOptionInput[] = retrying ? (improvement?.replaced ?? []) : [];
  const changed: Record<string, string> = {};
  const changedKeys = new Set<string>();
  for (const entry of resulting) {
    if (!entry.changed) continue;
    changedKeys.add(entry.option_key);
    changed[entry.option_key] = entry.note ?? 'The label or description differs.';
  }

  const round = again
    ? replaceRound(
        packet.scores as PacketScores,
        packet.retries ?? firstRound(packet.scores as PacketScores).retries,
        scores,
      )
    : retrying
      ? nextRound(
          packet.scores as PacketScores,
          packet.retries ?? firstRound(packet.scores as PacketScores).retries,
          {
            scores,
            changedKeys,
            changed,
            replaced,
            labelOf: (key) => labels.get(key) ?? key,
          },
        )
      : firstRound(scores);

  const leaves: PacketLeavesBehind = Object.fromEntries(counts);
  const undo = new Map(
    cleaned.map((entry) => [entry.input.option_key, undoFor(packet.category, entry.input)]),
  );
  const rankable: RankableOption[] = Object.keys(round.scores).map((key) => ({
    option_key: key,
    score: round.scores[key],
    leaves_behind: leaves[key],
    undo_class: undo.get(key)?.class,
  }));
  const ranked = rankOptions(rankable);
  const best = ranked[0];
  const bestUndo = undo.get(best.option_key) as { class: UndoClass; stated: boolean };
  const undoClass: PacketUndoClass = {
    class: bestUndo.class,
    rule: bestUndo.stated
      ? 'stated for the first ranked option and kept by the script'
      : `default for ${packet.category}`,
    by_option: Object.fromEntries([...undo].map(([key, entry]) => [key, entry.class])),
  };

  const flags = (file.sensitive_flags ?? []).map((flag, index) => {
    const text = plainText(`sensitive_flags[${index}]`, flag);
    return text.slice(0, SENSITIVE_FLAG_MAX);
  });
  const sensitive = evaluateSensitive(
    {
      category: packet.category,
      paths: file.touches,
      planFlags: file.plan_flags,
      undoClass: bestUndo.class,
      scores: round.scores,
      pickedKey: best.option_key,
      flags,
    },
    packet.sensitive,
  );
  const options: ContractDecisionOption[] = ranked.map((entry) => {
    const existing = known.get(entry.option_key);
    const result = resulting.find((item) => item.option_key === entry.option_key);
    const description = result?.description ?? existing?.one_line_preview;
    return {
      option_key: entry.option_key,
      label: labels.get(entry.option_key) ?? entry.option_key,
      ...(description ? { one_line_preview: description } : {}),
      ...(existing?.quality_notes ? { quality_notes: existing.quality_notes } : {}),
      ...(existing?.evidence !== undefined ? { evidence: existing.evidence } : {}),
      ...(result?.spec_edits !== undefined ? { spec_edits: result.spec_edits } : {}),
      trade_off: weakestPointText(entry.score),
    };
  });
  const stars = best.score.stars;
  const weakest = weakestPointText(best.score);
  const recommendationText =
    stars >= STAR_BAR
      ? `${recommendedByLabel(displayName)}: ${weakest}`
      : `Best of these at ${stars} of 5 stars after ${round.retries.count} retries: ${weakest}`;

  const rated: PendingContractDecision = {
    ...packet,
    options,
    recommendation: best.option_key,
    recommendation_text: recommendationText,
    scores: round.scores,
    retries: withAgents(packet, round.retries, raterId),
    leaves_behind: leaves,
    undo_class: undoClass,
    assumptions: [...(packet.assumptions ?? []), ...textList('assumptions', file.assumptions)],
    sensitive,
    score_check: {
      status: 'done',
      lens_version: LENS_VERSION,
      ...(raterId ? { rated_by: raterId } : {}),
    },
    adjudication: undefined,
    improvement: undefined,
  };
  return withIndependence(rated);
}

export function scoreOutcomeFor(packet: PendingContractDecision): ScoreOutcome {
  const scores = packet.scores as PacketScores;
  return {
    id: packet.id,
    rated: true,
    recommendation: packet.recommendation ?? undefined,
    options: packet.options.map((entry) => ({
      option_key: entry.option_key,
      stars: scores[entry.option_key].stars,
      weakest: entry.trade_off ?? '',
    })),
    retry: retryStatus(scores, packet.retries),
    sensitive: packet.sensitive?.sensitive === true,
  };
}

export function markNotRated(
  projectRoot: string,
  packet: PendingContractDecision,
  reason: string,
): ScoreOutcome {
  const next: PendingContractDecision = {
    ...packet,
    score_check: { status: 'done', not_rated: reason, lens_version: LENS_VERSION },
  };
  writePendingContractPacket(projectRoot, next);
  return {
    id: packet.id,
    rated: false,
    not_rated: reason,
    ...nextStepFields(projectRoot, next),
  };
}

export function scoreDecision(
  projectRoot: string,
  id: string,
  raw: unknown,
  options: ScoreOptions = {},
): ScoreOutcome {
  const packet = readPendingContractPacket(projectRoot, id);
  if (packet === null) {
    throw new Error(`Pending decision ${id} not found, or it is not a packet that can be rated.`);
  }
  if (isUnscoredCategory(packet.category)) {
    throw new Error(
      `${id} is one of ${currentDisplayName()}'s own fixed questions. It gets no stars.`,
    );
  }
  const displayName = options.displayName ?? currentDisplayName();
  return withPacketLock(projectRoot, id, () => rateLocked(projectRoot, id, raw, displayName));
}

function withNextStep(
  projectRoot: string,
  packet: PendingContractDecision,
  refusal: NotYetRefusal,
): NotYetRefusal {
  const { next_step } = nextStepFields(projectRoot, packet);
  return next_step === undefined
    ? refusal
    : new NotYetRefusal(`${refusal.message} ${next_step.next}`, { cause: refusal });
}

function rateLocked(
  projectRoot: string,
  id: string,
  raw: unknown,
  displayName: string,
): ScoreOutcome {
  const packet = readPendingContractPacket(projectRoot, id);
  if (packet === null) throw new Error(`Pending decision ${id} not found.`);
  try {
    assertAgentSuppliedNothing(raw, displayName);
    const rated = applyRating(projectRoot, packet, parseFile(raw), displayName);
    writePendingContractPacket(projectRoot, rated);
    return { ...scoreOutcomeFor(rated), ...nextStepFields(projectRoot, rated) };
  } catch (error) {
    if (error instanceof MissingIdRefusal) {
      const retries = packet.retries as PacketRetries;
      writePendingContractPacket(projectRoot, {
        ...packet,
        retries: { ...retries, refused_without_id: (retries.refused_without_id ?? 0) + 1 },
      });
    }
    if (error instanceof MissingIdRefusal) throw error;
    if (error instanceof NotYetRefusal) throw withNextStep(projectRoot, packet, error);
    if (error instanceof ScoringRefusal) {
      const refusals = (packet.score_check?.refusals ?? 0) + 1;
      if (refusals >= MAX_REFUSED_ATTEMPTS) {
        markNotRated(projectRoot, packet, `the rating was refused ${refusals} times`);
        throw new ScoringRefusal(
          `${error.message} The rating was refused ${refusals} times, so this question is asked as not rated.`,
        );
      }
      writePendingContractPacket(projectRoot, {
        ...packet,
        score_check: { ...(packet.score_check ?? { status: 'required' }), refusals },
      });
      throw error;
    }
    return markNotRated(projectRoot, packet, 'scoring failed');
  }
}

export function markQuestionNotRated(
  projectRoot: string,
  id: string,
  reason: string,
): ScoreOutcome {
  const packet = readPendingContractPacket(projectRoot, id);
  if (packet === null) throw new Error(`Pending decision ${id} not found.`);
  if (isUnscoredCategory(packet.category)) {
    throw new Error(
      `${id} is one of ${currentDisplayName()}'s own fixed questions. It gets no stars.`,
    );
  }
  return markNotRated(projectRoot, packet, sanitizeAgentText(reason) || 'no reason given');
}
