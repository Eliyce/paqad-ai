import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { PATHS } from '@/core/constants/paths.js';
import { currentDisplayName } from '@/bundle/current.js';
import { recordSuggestionOutcome } from '@/decision-reuse/index.js';
import { alreadyAnsweredMessage, readPendingContractPacket } from '@/decisions/authoring.js';
import { withPacketLock } from '@/decisions/scoring/packet-lock.js';
import { stepLeft } from '@/decisions/scoring/road.js';
import { lensByNumber } from '@/decisions/scoring/lenses.js';
import { rankOptions } from '@/decisions/scoring/order.js';
import {
  cardLensNumbers,
  differingLenses,
  recommendationState,
} from '@/decisions/scoring/present.js';
import { recommendedByLabel } from '@/decisions/scoring/recommended-by.js';
import { scoresMatchAnswers, weakestLens } from '@/decisions/scoring/score.js';
import type { EarlyAnswer, PacketScores } from '@/decisions/scoring/types.js';
import { appendModuleMapEvent } from '@/module-decisions/events.js';
import { canTransition, isExpired, type ModuleDecision } from '@/module-decisions/schema.js';
import { listDecisionsByState, readDecision, writeDecision } from '@/module-decisions/store.js';
import {
  isStrictDecisionId,
  type DecisionOption,
  type DecisionPacket,
} from '@/planning/decision-packet.js';
import { DecisionStore } from '@/planning/decision-store.js';
import { specLineWriter } from '@/spec/answer-lines.js';

export const DASHBOARD_ACTOR = 'dashboard';

export const SCORE_MISMATCH_NOTE = 'Score does not match its answers';
export const BELOW_THE_BAR_WORDS = 'Below the bar';
export const BEST_OF_THESE_WORDS = 'best of these';

export interface ApprovalsOptionRating {
  stars: number | null;
  weakest: string | null;
  recommended_by: string | null;
  note: string | null;
}

export interface ApprovalsCompareRow {
  lens: string;
  cells: Array<{ option_key: string; score: number | null }>;
}

export interface ApprovalsPauseItem {
  kind: 'pause';
  id: string;
  category: string;
  question: string;
  context: string;
  options: Array<
    Pick<DecisionOption, 'option_key' | 'label' | 'one_line_preview' | 'trade_off' | 'spec_edits'> &
      ApprovalsOptionRating
  >;
  recommendation: string | null;
  recommendation_reason: string | null;
  rated: boolean;
  retries: number;
  bar_note: string | null;
  compare: ApprovalsCompareRow[];
  requested_by: string;
  created_at: string;
  ttl_until: string;
}

export interface ApprovalsProposalItem {
  kind: 'module-proposal';
  id: string;
  proposed_slug: string;
  proposed_name: string;
  reasoning: string;
  confidence: ModuleDecision['confidence'];
  prompt_excerpt: string;
  created_at: string;
  expires_at: string;
}

export interface ApprovalsFeed {
  generatedAt: string;
  pauses: ApprovalsPauseItem[];
  proposals: ApprovalsProposalItem[];
  pendingCount: number;
}

export class ApprovalNotFoundError extends Error {
  constructor(id: string) {
    super(`No pending approval found for ${id}.`);
    this.name = 'ApprovalNotFoundError';
  }
}

export class ApprovalConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ApprovalConflictError';
  }
}

function ratingOf(
  packet: DecisionPacket,
  scores: PacketScores | undefined,
  optionKey: string,
  state: ReturnType<typeof recommendationState>,
): ApprovalsOptionRating {
  const score = scores?.[optionKey];
  if (!score) return { stars: null, weakest: null, recommended_by: null, note: null };
  if (!scoresMatchAnswers(score)) {
    return { stars: null, weakest: null, recommended_by: null, note: SCORE_MISMATCH_NOTE };
  }
  const weakest = weakestLens(score);
  const first = packet.recommendation === optionKey;
  return {
    stars: score.stars,
    weakest: weakest && (weakest.score ?? 5) < 5 ? (weakest.short ?? weakest.reason) : null,
    recommended_by:
      first && state === 'recommended' ? recommendedByLabel(currentDisplayName()) : null,
    note:
      score.stars < 4
        ? first && state === 'best'
          ? `${BELOW_THE_BAR_WORDS}, ${BEST_OF_THESE_WORDS}`
          : BELOW_THE_BAR_WORDS
        : null,
  };
}

function compareRows(packet: DecisionPacket, scores: PacketScores): ApprovalsCompareRow[] {
  return cardLensNumbers(scores, differingLenses(scores)).map((number) => ({
    lens: lensByNumber(number)?.name ?? `Lens ${number}`,
    cells: packet.options
      .filter((option) => scores[option.option_key])
      .map((option) => {
        const entry = scores[option.option_key]!.lenses.find((item) => item.lens === number);
        return {
          option_key: option.option_key,
          score: entry && entry.applicable ? entry.score : null,
        };
      }),
  }));
}

function orderedOptions(packet: DecisionPacket, scores: PacketScores | undefined) {
  if (!scores) return packet.options;
  const ranked = rankOptions(
    packet.options
      .filter((option) => scores[option.option_key])
      .map((option) => ({
        option_key: option.option_key,
        score: scores[option.option_key]!,
      })),
  ).map((entry) => entry.option_key);
  const rest = packet.options.filter((option) => !ranked.includes(option.option_key));
  return [
    ...ranked.map((key) => packet.options.find((option) => option.option_key === key)!),
    ...rest,
  ];
}

function pauseItem(packet: DecisionPacket): ApprovalsPauseItem {
  const scores = packet.scores;
  const state = recommendationState({ ...packet, options: packet.options });
  const sound = scores !== undefined && Object.values(scores).every(scoresMatchAnswers);
  const best = packet.recommendation ? scores?.[packet.recommendation] : undefined;
  return {
    kind: 'pause',
    id: packet.decision_id,
    category: packet.category,
    question: packet.question,
    context: packet.context,
    options: orderedOptions(packet, scores).map((option) => ({
      option_key: option.option_key,
      label: option.label,
      one_line_preview: option.one_line_preview,
      trade_off: option.trade_off,
      ...(option.spec_edits !== undefined ? { spec_edits: option.spec_edits } : {}),
      ...ratingOf(packet, scores, option.option_key, state),
    })),
    recommendation: packet.recommendation ?? null,
    recommendation_reason: packet.recommendation_reason ?? null,
    rated: scores !== undefined,
    retries: packet.retries?.count ?? 0,
    bar_note:
      best && scoresMatchAnswers(best) && best.stars < 4
        ? state === 'best'
          ? `${BELOW_THE_BAR_WORDS}, ${BEST_OF_THESE_WORDS}`
          : BELOW_THE_BAR_WORDS
        : null,
    compare: scores && sound ? compareRows(packet, scores) : [],
    requested_by: packet.requested_by,
    created_at: packet.created_at,
    ttl_until: packet.ttl_until,
  };
}

function proposalItem(decision: ModuleDecision): ApprovalsProposalItem {
  return {
    kind: 'module-proposal',
    id: decision.id,
    proposed_slug: decision.proposed_slug,
    proposed_name: decision.proposed_name,
    reasoning: decision.reasoning,
    confidence: decision.confidence,
    prompt_excerpt: decision.source_of_decision.prompt_excerpt,
    created_at: decision.created_at,
    expires_at: decision.expires_at,
  };
}

export function buildApprovalsFeed(projectRoot: string): ApprovalsFeed {
  const store = new DecisionStore(projectRoot);
  const pauses: ApprovalsPauseItem[] = [];
  for (const id of store.listPendingDecisionIds()) {
    const result = store.readPendingResult(id);
    if (result.packet) pauses.push(pauseItem(result.packet));
  }

  const now = new Date();
  const proposals = listDecisionsByState(projectRoot, 'proposed')
    .filter((decision) => !isExpired(decision, now))
    .map(proposalItem);

  const byNewest = (a: { created_at: string }, b: { created_at: string }): number =>
    b.created_at.localeCompare(a.created_at);
  pauses.sort(byNewest);
  proposals.sort(byNewest);

  return {
    generatedAt: now.toISOString(),
    pauses,
    proposals,
    pendingCount: pauses.length + proposals.length,
  };
}

export function appendDashboardAudit(
  projectRoot: string,
  action: string,
  fields: Record<string, string>,
): void {
  const path = join(projectRoot, PATHS.AUDIT_LOG);
  mkdirSync(dirname(path), { recursive: true });
  const pairs = Object.entries({ actor: DASHBOARD_ACTOR, ...fields })
    .map(([key, value]) => `${key}="${value.replace(/"/g, "'")}"`)
    .join(' ');
  appendFileSync(path, `[${new Date().toISOString()}] INFO ${action} ${pairs}\n`);
}

export interface ResolvePauseInput {
  decisionId: string;
  chosenOptionKey: string;
  note?: string;
}

export interface ResolvePauseResult {
  id: string;
  status: 'resolved';
  chosen_option_key: string;
  decided_by: 'human';
}

export function resolvePauseDecision(
  projectRoot: string,
  input: ResolvePauseInput,
): ResolvePauseResult {
  if (!isStrictDecisionId(input.decisionId)) return resolvePauseLocked(projectRoot, input);
  return withPacketLock(projectRoot, input.decisionId, () =>
    resolvePauseLocked(projectRoot, input),
  );
}

function earlyFromApprovals(projectRoot: string, id: string): EarlyAnswer | undefined {
  if (!isStrictDecisionId(id)) return undefined;
  const packet = readPendingContractPacket(projectRoot, id);
  const left = packet === null ? null : stepLeft(projectRoot, packet);
  return left === null ? undefined : { step_left: left.step, person_proven: true };
}

function resolvePauseLocked(projectRoot: string, input: ResolvePauseInput): ResolvePauseResult {
  const store = new DecisionStore(projectRoot);
  const result = store.readPendingResult(input.decisionId);
  if (!result.packet) {
    const answered = alreadyAnsweredMessage(projectRoot, input.decisionId);
    if (answered !== null) throw new ApprovalConflictError(answered);
    if (result.error) {
      throw new ApprovalConflictError(
        `Decision ${input.decisionId} cannot be resolved: ${result.error}`,
      );
    }
    throw new ApprovalNotFoundError(input.decisionId);
  }
  const packet = result.packet;
  const validKeys = packet.options.map((option) => option.option_key);
  if (!validKeys.includes(input.chosenOptionKey)) {
    throw new ApprovalConflictError(
      `Option '${input.chosenOptionKey}' is not one of ${input.decisionId}'s options (${validKeys.join(', ')}).`,
    );
  }

  const earlyAnswer = earlyFromApprovals(projectRoot, input.decisionId);
  const change = (packet as DecisionPacket & { change?: string }).change;
  const origin = (packet as DecisionPacket & { origin?: string }).origin;
  specLineWriter(projectRoot)(
    {
      packet: {
        id: input.decisionId,
        title: packet.question,
        options: packet.options,
        ...(change ? { change } : {}),
        ...(origin ? { origin } : {}),
      },
      chosen: input.chosenOptionKey,
    },
    () =>
      store.resolve({
        decisionId: input.decisionId,
        ...(earlyAnswer ? { earlyAnswer } : {}),
        humanResponse: {
          chosen_option_key: input.chosenOptionKey,
          intent: 'explicit',
          explanation_rounds_used: 0,
          responded_at: new Date().toISOString(),
          responded_by: DASHBOARD_ACTOR,
          carry_over_scope: 'session',
          ...(input.note ? { note: input.note } : {}),
        },
        respondedByProvider: DASHBOARD_ACTOR,
      }),
  );
  recordSuggestionOutcome(projectRoot, {
    forDecision: input.decisionId,
    category: packet.category,
    chosen: input.chosenOptionKey,
    change,
    suggestion: packet.suggestion,
  });
  appendDashboardAudit(projectRoot, 'dashboard-decision-resolved', {
    decision_id: input.decisionId,
    chosen_option_key: input.chosenOptionKey,
  });
  return {
    id: input.decisionId,
    status: 'resolved',
    chosen_option_key: input.chosenOptionKey,
    decided_by: 'human',
  };
}

export interface ModuleProposalResult {
  id: string;
  state: 'accepted' | 'rejected';
  proposed_slug: string;
}

function transitionModuleProposal(
  projectRoot: string,
  id: string,
  target: 'accepted' | 'rejected',
): ModuleProposalResult {
  const decision = readDecision(projectRoot, id);
  if (decision === null) {
    throw new ApprovalNotFoundError(id);
  }
  if (!canTransition(decision.state, target)) {
    throw new ApprovalConflictError(
      `Module decision ${id} is '${decision.state}' and cannot become '${target}'.`,
    );
  }
  const now = new Date().toISOString();
  const updated: ModuleDecision = {
    ...decision,
    state: target,
    updated_at: now,
    approved_by: target === 'accepted' ? DASHBOARD_ACTOR : decision.approved_by,
  };
  writeDecision(projectRoot, updated);
  appendModuleMapEvent(projectRoot, {
    ts: now,
    type: target === 'accepted' ? 'module.declared' : 'module.decision.rejected',
    slug: decision.proposed_slug,
    via: id,
    approved_by: DASHBOARD_ACTOR,
  });
  appendDashboardAudit(projectRoot, `dashboard-module-proposal-${target}`, {
    decision_id: id,
    slug: decision.proposed_slug,
  });
  return { id, state: target, proposed_slug: decision.proposed_slug };
}

export function acceptModuleProposal(projectRoot: string, id: string): ModuleProposalResult {
  return transitionModuleProposal(projectRoot, id, 'accepted');
}

export function rejectModuleProposal(projectRoot: string, id: string): ModuleProposalResult {
  return transitionModuleProposal(projectRoot, id, 'rejected');
}
