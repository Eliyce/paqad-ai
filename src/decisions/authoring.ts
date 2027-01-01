import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';

import { currentDisplayName } from '@/bundle/current.js';
import { PATHS } from '@/core/constants/paths.js';
import { recordDecisionReuse, recordSuggestionOutcome } from '@/decision-reuse/index.js';
import { renameWithRetrySync } from '@/core/fs/atomic-rename.js';
import { ulid } from '@/core/ids/ulid.js';
import {
  earlierCheckToKeep,
  isStrictDecisionId,
  type DecidedBy,
  type DecisionOptionEvidence,
  type SpecEdit,
  type ReviewState,
  type DecisionSuggestion,
  type EarlierCheck,
} from '@/planning/decision-packet.js';
import { appendDecisionAuditEvent } from '@/planning/decision-audit.js';
import { DecisionStore } from '@/planning/decision-store.js';
import { noteJourneyDecision } from '@/onboarding/journey/packets.js';

import {
  assertEarlierCheckDone,
  EARLY_REASON_MISSING,
  earlierCheckFor,
  NO_STANDING_ANSWER_CATEGORIES,
  shellArg,
  titleCheckFor,
  type DecisionCreateResult,
} from './earlier-answers.js';
import { NOT_SEPARATE_REASON } from './scoring/auto.js';
import { assertScoreCheckDone } from './scoring/score-check-state.js';
import { stageAgentLiveInSession } from './agent-context.js';
import { isAiAnswer, resolverIdentity, responderFor } from './decided-by.js';
import { STAR_BAR } from './scoring/lenses.js';
import { isUnscoredCategory, scoreCheckOnOpen } from './scoring/score-check-state.js';
import { withPacketLock } from './scoring/packet-lock.js';
import { stepLeft } from './scoring/road.js';
import type {
  EarlyAnswer,
  PacketAdjudication,
  PacketImprovement,
  PacketLeavesBehind,
  PacketRetries,
  PacketScores,
  PacketSensitive,
  PacketUndoClass,
  ScoreCheck,
} from './scoring/types.js';
import { saveWithSpecLines, type SpecLineWriter } from './spec-line-writer.js';
import { readAnyDecisionPacket, richFieldsFor, STANDING_ANSWER_RESPONDER } from './packet-shape.js';
import {
  addStandingAnswer,
  assertNotStageAgent,
  findStandingAnswer,
  isStandingFileReadable,
  STANDING_FILE_UNREADABLE,
  type StandingAnswer,
} from './standing-answers.js';

export type ContractDecisionOrigin =
  | 'evidence-armed'
  | 'expert-conflict'
  | 'fix-proof'
  | 'gap-question'
  | 'spec-question'
  | 'choice-search';

export interface ContractDecisionOption {
  option_key: string;
  label: string;
  one_line_preview?: string;
  trade_off?: string;
  quality_notes?: Record<string, string>;
  evidence?: DecisionOptionEvidence;
  spec_edits?: SpecEdit[];
}

export interface PendingContractDecision {
  id: string;
  category: string;
  title: string;
  context: string;
  options: ContractDecisionOption[];
  recommendation: string | null;
  created_at: string;
  status: 'pending';
  origin?: ContractDecisionOrigin;
  change?: string;
  workstream?: string;
  search_not_separate?: true;
  earlier_check?: EarlierCheck;
  suggestion?: DecisionSuggestion;
  score_check?: ScoreCheck;
  scores?: PacketScores;
  retries?: PacketRetries;
  leaves_behind?: PacketLeavesBehind;
  undo_class?: PacketUndoClass;
  assumptions?: string[];
  sensitive?: PacketSensitive;
  recommendation_text?: string;
  fixed?: boolean;
  opened_by?: string;
  adjudication?: PacketAdjudication;
  improvement?: PacketImprovement;
}

export interface ResolvedContractDecision extends Omit<PendingContractDecision, 'status'> {
  status: 'resolved';
  chosen: string;
  rationale: string;
  resolved_at: string;
  responded_by?: string;
  decided_by?: DecidedBy;
  review?: ReviewState;
  overrules?: string;
  early_answer?: EarlyAnswer;
  invariants?: { invariant_id: string; statement: string }[];
}

export interface CreateDecisionInput {
  category: string;
  title: string;
  context: string;
  options: ContractDecisionOption[];
  recommendation?: string | null;
  origin?: ContractDecisionOrigin;
  change?: string | null;
  workstream?: string | null;
  askAnyway?: boolean;
  agentWorded?: boolean;
  scored?: boolean;
  fixed?: boolean;
  searchNotSeparate?: boolean;
}

export function mintDecisionId(): string {
  return `D-${ulid()}`;
}

export function isContractDecisionId(id: string): boolean {
  return isStrictDecisionId(id);
}

export function assertContractDecisionId(id: string): void {
  if (!isContractDecisionId(id)) {
    throw new Error(
      `Decision id "${id}" must be the collision-free D-<ULID> form. ` +
        `Mint one with mintDecisionId() (never hand-write a sequential D-{N}).`,
    );
  }
}

function validateCreateInput(input: CreateDecisionInput): string[] {
  const errors: string[] = [];
  if (input.category.trim().length === 0) {
    errors.push('category is required');
  }
  if (input.title.trim().length === 0) {
    errors.push('title is required');
  }
  if (input.context.trim().length === 0) {
    errors.push('context is required');
  }
  if (!Array.isArray(input.options) || input.options.length < 2) {
    errors.push('at least 2 options are required');
  } else {
    const seen = new Set<string>();
    for (const [index, option] of input.options.entries()) {
      if (typeof option?.option_key !== 'string' || option.option_key.trim().length === 0) {
        errors.push(`options[${index}].option_key is required`);
        continue;
      }
      if (typeof option.label !== 'string' || option.label.trim().length === 0) {
        errors.push(`options[${index}].label is required`);
      }
      if (seen.has(option.option_key)) {
        errors.push(`options[${index}].option_key "${option.option_key}" is duplicated`);
      }
      seen.add(option.option_key);
    }
  }
  if (
    input.recommendation !== undefined &&
    input.recommendation !== null &&
    !input.options?.some((option) => option.option_key === input.recommendation)
  ) {
    errors.push('recommendation must reference an option_key');
  }
  return errors;
}

export function createPendingDecision(
  projectRoot: string,
  input: CreateDecisionInput,
): DecisionCreateResult {
  const errors = validateCreateInput(input);
  if (errors.length > 0) {
    throw new Error(`Cannot create decision packet: ${errors.join('; ')}`);
  }

  const id = mintDecisionId();
  const packet: PendingContractDecision = {
    id,
    category: input.category,
    title: input.title,
    context: input.context,
    options: input.options.map(contractOption),
    recommendation: input.recommendation ?? null,
    created_at: new Date().toISOString(),
    status: 'pending',
    ...(input.origin !== undefined ? { origin: input.origin } : {}),
    ...(input.change ? { change: input.change } : {}),
    ...(input.workstream ? { workstream: input.workstream } : {}),
    ...(input.searchNotSeparate ? { search_not_separate: true as const } : {}),
    ...(process.env.SE_AGENT_ID?.trim() ? { opened_by: process.env.SE_AGENT_ID.trim() } : {}),
  };

  const rule = input.askAnyway
    ? null
    : findStandingAnswer(projectRoot, {
        category: packet.category,
        question: packet.title,
        optionKeys: packet.options.map((option) => option.option_key),
      });
  if (rule !== null) return answerFromStandingRule(projectRoot, packet, rule);

  const path = packetPath(projectRoot, PATHS.DECISIONS_PENDING_DIR, id);
  const check = earlierCheckOnOpen(projectRoot, packet, path, input.agentWorded === true);
  if (check !== null) packet.earlier_check = check;
  const fixed = input.fixed === true || isUnscoredCategory(packet.category);
  if (fixed) packet.fixed = true;
  const scoring = scoreCheckOnOpen(packet.category, input.scored === true && !fixed);
  if (scoring !== null) {
    packet.score_check = scoring;
    packet.recommendation = null;
  }

  atomicWriteJson(path, withRichFields(packet));
  noteJourneyDecision(projectRoot, id);
  return { id, path };
}

function earlierCheckOnOpen(
  projectRoot: string,
  packet: PendingContractDecision,
  path: string,
  listTitles: boolean,
): EarlierCheck | null {
  if (richFieldsFor(packet) === null) return null;
  const { id: excludeId, category } = packet;
  return listTitles
    ? titleCheckFor(projectRoot, { excludeId, category, path })
    : earlierCheckFor(projectRoot, { question: packet.title, excludeId, category });
}

function answerFromStandingRule(
  projectRoot: string,
  packet: PendingContractDecision,
  rule: StandingAnswer,
): DecisionCreateResult {
  const resolved: ResolvedContractDecision = {
    ...packet,
    status: 'resolved',
    chosen: rule.chosen,
    rationale: `Standing answer ${rule.id}`,
    resolved_at: new Date().toISOString(),
    responded_by: STANDING_ANSWER_RESPONDER,
  };
  const path = packetPath(projectRoot, PATHS.DECISIONS_RESOLVED_DIR, packet.id);
  const file = withRichFields(resolved);
  atomicWriteJson(path, file);
  const written = readAnyDecisionPacket(file);
  if (written !== null) {
    appendDecisionAuditEvent(projectRoot, {
      event: 'decision-resolved-by-rule',
      decision_id: written.decision_id,
      fingerprint: written.fingerprint,
      task_session_id: written.task_session_id,
      provider: STANDING_ANSWER_RESPONDER,
      timestamp: resolved.resolved_at,
      category: written.category,
      responded_by: STANDING_ANSWER_RESPONDER,
      chosen_option_key: rule.chosen,
      intent: written.human_response?.intent,
    });
  }
  recordDecisionReuse(projectRoot, {
    kind: 'reuse',
    decisionId: rule.from_decision,
    matchKind: 'standing',
    category: packet.category,
    chosenOptionKey: rule.chosen,
    sourcePath: packetPathRelative(packet.id),
    note: `Standing answer ${rule.id} answered ${packet.id}`,
    change: packet.change,
    forDecision: packet.id,
    ruleId: rule.id,
  });
  const label = packet.options.find((option) => option.option_key === rule.chosen)!.label;
  return { id: packet.id, path, reused: { rule: rule.id, chosen: rule.chosen, label } };
}

export function assertAlwaysAllowed(projectRoot: string, id: string, other?: string): void {
  assertNotStageAgent('set a standing answer');
  if (other) {
    throw new Error('--always cannot be used with --other: a write-in could never match again.');
  }
  const pendingPath = packetPath(projectRoot, PATHS.DECISIONS_PENDING_DIR, id);
  if (!existsSync(pendingPath)) return;
  const stored = JSON.parse(readFileSync(pendingPath, 'utf8')) as StoredPacket;
  if (stored.id === undefined) {
    throw new Error(
      `--always is refused for ${id}: rules do not apply to packets opened this way.`,
    );
  }
  if (richFieldsFor(stored as PendingContractDecision) === null) {
    throw new Error(`--always is refused for ${id}: this question has no stable fingerprint.`);
  }
  if (NO_STANDING_ANSWER_CATEGORIES.includes(stored.category ?? '')) {
    throw new Error(`--always is refused for the category ${stored.category}.`);
  }
  if (!isStandingFileReadable(projectRoot)) {
    throw new Error(STANDING_FILE_UNREADABLE);
  }
}

export interface AnswerDecisionOptions {
  change?: string | null;
  always?: boolean;
  decidedBy?: DecidedBy;
  early?: string;
  byAuto?: true;
  specLines?: SpecLineWriter;
}

export interface MayAnswerOptions {
  early?: string;
  byAuto?: true;
  command?: string;
}

export function assertMayAnswer(
  projectRoot: string,
  id: string,
  chosen: string,
  options: MayAnswerOptions = {},
): EarlyAnswer | undefined {
  const packet = readPendingContractPacket(projectRoot, id);
  const left = packet === null ? null : stepLeft(projectRoot, packet);
  if (left === null || (options.byAuto === true && left.step === 'auto')) {
    assertEarlierCheckDone(projectRoot, id);
    assertScoreCheckDone(projectRoot, id);
    return undefined;
  }
  if (options.early === undefined) {
    const command = options.command ?? `paqad-ai decision resolve ${id} ${shellArg(chosen)}`;
    throw new Error(
      `${id} is not ready for an answer. ${left.reason} ${left.next} To answer it now on purpose, run: ${command} --early '<why it is answered now>'`,
    );
  }
  assertNotStageAgent('answer a question early');
  if (options.early.trim() === '') throw new Error(EARLY_REASON_MISSING);
  return { step_left: left.step, person_proven: false };
}

export function alreadyAnsweredMessage(projectRoot: string, id: string): string | null {
  const path = packetPath(projectRoot, PATHS.DECISIONS_RESOLVED_DIR, id);
  if (!existsSync(path)) return null;
  const packet = JSON.parse(readFileSync(path, 'utf8')) as ResolvedContractDecision &
    Parameters<typeof isAiAnswer>[0];
  const ai = isAiAnswer(packet);
  const how = ai
    ? `To change it, a person runs paqad-ai decision overrule ${id} <option>.`
    : 'To change it, open the question again with paqad-ai decision create --ask-anyway.';
  return `${id} was already answered by ${ai ? `${currentDisplayName()} (AI)` : 'a person'}. The first recorded answer stands, and a later answer is refused. ${how}`;
}

export function answerPendingDecision(
  projectRoot: string,
  id: string,
  chosen: string,
  rationale = '',
  options: AnswerDecisionOptions = {},
): { path: string; packet: ResolvedContractDecision; rule?: StandingAnswer } {
  if (options.always) assertAlwaysAllowed(projectRoot, id);
  const result = resolvePendingDecision(projectRoot, id, chosen, rationale, options);
  if (!options.always) return result;
  const rule = addStandingAnswer(projectRoot, {
    category: result.packet.category,
    question: result.packet.title,
    optionKeys: result.packet.options.map((option) => option.option_key),
    chosen,
    fromDecision: id,
  });
  return { ...result, rule };
}

export function resolvePendingDecision(
  projectRoot: string,
  id: string,
  chosen: string,
  rationale = '',
  options: Omit<AnswerDecisionOptions, 'always'> = {},
): { path: string; packet: ResolvedContractDecision } {
  assertContractDecisionId(id);
  return withPacketLock(projectRoot, id, () =>
    resolveLocked(projectRoot, id, chosen, rationale, options),
  );
}

function resolveLocked(
  projectRoot: string,
  id: string,
  chosen: string,
  rationale: string,
  options: Omit<AnswerDecisionOptions, 'always'>,
): { path: string; packet: ResolvedContractDecision } {
  if (typeof chosen !== 'string' || chosen.trim() === '') {
    throw new Error(
      `An empty answer is not an answer. ${id} stays waiting until an option is picked.`,
    );
  }
  const decidedBy =
    options.decidedBy ?? resolverIdentity(process.env, stageAgentLiveInSession(projectRoot));
  const pendingPath = packetPath(projectRoot, PATHS.DECISIONS_PENDING_DIR, id);
  if (!existsSync(pendingPath)) {
    const answered = alreadyAnsweredMessage(projectRoot, id);
    if (answered !== null) throw new Error(answered);
    throw new Error(`Pending decision ${id} not found at ${pendingPath}.`);
  }
  const stored = JSON.parse(readFileSync(pendingPath, 'utf8')) as StoredPacket;
  assertAiMayAnswer(stored, chosen, decidedBy);
  const early = assertMayAnswer(projectRoot, id, chosen, options);

  if (stored.id === undefined && stored.decision_id !== undefined) {
    return resolveStorePacket(projectRoot, id, stored, chosen, rationale, decidedBy);
  }
  const pending = stored as PendingContractDecision;
  if (!pending.options?.some((option) => option.option_key === chosen)) {
    const keys = pending.options?.map((option) => option.option_key).join(', ') ?? '';
    throw new Error(`Chosen option "${chosen}" is not one of the packet's options (${keys}).`);
  }

  const resolved: ResolvedContractDecision = {
    ...pending,
    ...(pending.earlier_check ? { earlier_check: earlierCheckToKeep(pending.earlier_check) } : {}),
    ...(pending.change === undefined && options.change ? { change: options.change } : {}),
    status: 'resolved',
    chosen,
    rationale,
    resolved_at: new Date().toISOString(),
    decided_by: decidedBy,
    ...(early ? { early_answer: early } : {}),
    ...(early && pending.score_check?.status === 'required'
      ? { score_check: { ...pending.score_check, status: 'done', not_rated: 'answered early' } }
      : {}),
    ...(decidedBy.kind === 'ai'
      ? { responded_by: responderFor(decidedBy), review: 'not reviewed' as const }
      : {}),
  };

  const resolvedPath = packetPath(projectRoot, PATHS.DECISIONS_RESOLVED_DIR, id);
  saveWithSpecLines(options.specLines, { packet: resolved, chosen }, () => {
    atomicWriteJson(resolvedPath, withRichFields(resolved));
    unlinkSync(pendingPath);
  });
  recordSuggestionOutcome(projectRoot, {
    forDecision: id,
    category: resolved.category,
    chosen,
    change: resolved.change,
    suggestion: resolved.suggestion,
  });
  if (early) {
    recordDecisionReuse(projectRoot, {
      kind: 'early-answer',
      decisionId: id,
      category: resolved.category,
      chosenOptionKey: chosen,
      note: options.early,
      change: resolved.change,
      forDecision: id,
    });
  }
  return { path: resolvedPath, packet: resolved };
}

type StoredPacket = Partial<PendingContractDecision> & { decision_id?: string; question?: string };

function resolveStorePacket(
  projectRoot: string,
  id: string,
  stored: StoredPacket,
  chosen: string,
  rationale: string,
  decidedBy: DecidedBy,
): { path: string; packet: ResolvedContractDecision } {
  if (!stored.options?.some((option) => option.option_key === chosen)) {
    const keys = stored.options?.map((option) => option.option_key).join(', ') ?? '';
    throw new Error(`Chosen option "${chosen}" is not one of the packet's options (${keys}).`);
  }
  const resolvedAt = new Date().toISOString();
  const path = new DecisionStore(projectRoot).resolve({
    decisionId: id,
    humanResponse: {
      chosen_option_key: chosen,
      intent: 'explicit',
      explanation_rounds_used: 0,
      responded_at: resolvedAt,
      responded_by: decidedBy.kind === 'ai' ? responderFor(decidedBy) : 'paqad-decision-cli',
      carry_over_scope: 'session',
      ...(rationale ? { note: rationale } : {}),
    },
  });
  recordSuggestionOutcome(projectRoot, {
    forDecision: id,
    category: stored.category,
    chosen,
    suggestion: stored.suggestion,
  });
  return {
    path,
    packet: {
      id,
      category: stored.category ?? '',
      title: stored.question ?? '',
      context: stored.context ?? '',
      options: stored.options,
      recommendation: stored.recommendation ?? null,
      created_at: stored.created_at ?? resolvedAt,
      status: 'resolved',
      chosen,
      rationale,
      resolved_at: resolvedAt,
    },
  };
}

function withRichFields(packet: PendingContractDecision | ResolvedContractDecision): object {
  const contractOnly = { ...packet, options: packet.options.map(contractOption) };
  for (const key of RICH_ONLY_KEYS) delete (contractOnly as Record<string, unknown>)[key];
  const rich = richFieldsFor(contractOnly);
  if (rich === null) return contractOnly;
  return {
    ...contractOnly,
    ...rich,
    ...(packet.suggestion ? { recommendation_reason: packet.suggestion.reason } : {}),
  };
}

const RICH_ONLY_KEYS = [
  'decision_id',
  'fingerprint',
  'question',
  'recommendation_reason',
  'confidence',
  'requested_by',
  'task_session_id',
  'ttl_until',
  'invalidation_watch',
  'human_response',
] as const;

function contractOption(option: ContractDecisionOption): ContractDecisionOption {
  return {
    option_key: option.option_key,
    label: option.label,
    ...(option.one_line_preview ? { one_line_preview: option.one_line_preview } : {}),
    ...(option.trade_off ? { trade_off: option.trade_off } : {}),
    ...(option.quality_notes ? { quality_notes: { ...option.quality_notes } } : {}),
    ...(option.evidence !== undefined ? { evidence: option.evidence } : {}),
    ...(option.spec_edits !== undefined ? { spec_edits: option.spec_edits } : {}),
  };
}

export interface ContractDecisionListEntry {
  id: string;
  category: string;
  title: string;
  status: 'pending' | 'resolved';
}

export interface StoredContractDecision {
  packet: PendingContractDecision;
  status: 'pending' | 'resolved';
}

export function readContractDecisions(projectRoot: string): StoredContractDecision[] {
  const rows: StoredContractDecision[] = [];
  const sources = [
    [PATHS.DECISIONS_PENDING_DIR, 'pending'],
    [PATHS.DECISIONS_RESOLVED_DIR, 'resolved'],
  ] as const;
  for (const [relativeDir, status] of sources) {
    const abs = join(projectRoot, relativeDir);
    let files: string[];
    try {
      files = readdirSync(abs);
    } catch {
      continue;
    }
    for (const file of files.filter((name) => name.endsWith('.json')).sort()) {
      try {
        const packet = JSON.parse(readFileSync(join(abs, file), 'utf8')) as PendingContractDecision;
        rows.push({ packet, status });
      } catch {}
    }
  }
  return rows;
}

export function listContractDecisions(projectRoot: string): ContractDecisionListEntry[] {
  return readContractDecisions(projectRoot).map(({ packet, status }) => ({
    id: packet.id,
    category: packet.category,
    title: packet.title,
    status,
  }));
}

export const WRITE_IN_REFUSED_ON_STORE_SHAPE =
  "This question takes only its listed options, so --other can't be used. Pick one of them.";

export function addWriteInOption(projectRoot: string, id: string, label: string): string {
  assertContractDecisionId(id);
  if (label.trim().length === 0) {
    throw new Error('A write-in option needs a non-empty label.');
  }
  const pendingPath = packetPath(projectRoot, PATHS.DECISIONS_PENDING_DIR, id);
  if (!existsSync(pendingPath)) {
    throw new Error(`Pending decision ${id} not found at ${pendingPath}.`);
  }
  const stored = JSON.parse(readFileSync(pendingPath, 'utf8')) as StoredPacket;
  if (stored.id === undefined && stored.decision_id !== undefined) {
    throw new Error(WRITE_IN_REFUSED_ON_STORE_SHAPE);
  }
  const pending = stored as PendingContractDecision;
  const existing = new Set(pending.options.map((option) => option.option_key));
  let key = 'other';
  let suffix = 2;
  while (existing.has(key)) {
    key = `other-${suffix++}`;
  }
  pending.options = [...pending.options, { option_key: key, label }];
  atomicWriteJson(pendingPath, withRichFields(pending));
  return key;
}

export function assertAiMayAnswer(
  packet: Pick<PendingContractDecision, 'sensitive' | 'scores' | 'search_not_separate'>,
  chosen: string,
  decidedBy: DecidedBy,
): void {
  if (decidedBy.kind !== 'ai') return;
  if (packet.search_not_separate === true) {
    throw new Error(
      `${NOT_SEPARATE_REASON} Hand it back, and the main session asks the person. If a stopped agent still counts as running, a person can answer in Approvals.`,
    );
  }
  if (packet.sensitive?.sensitive === true) {
    throw new Error(
      'This question is sensitive, so only a person answers it. It is never saved as decided by AI.',
    );
  }
  const stars = packet.scores?.[chosen]?.stars;
  if (stars !== undefined && stars < STAR_BAR) {
    throw new Error(
      `Option ${chosen} has ${stars} stars, below the bar of ${STAR_BAR}. It is never saved as decided by AI.`,
    );
  }
}

export function writeResolvedContractPacket(
  projectRoot: string,
  packet: ResolvedContractDecision,
): string {
  assertContractDecisionId(packet.id);
  const path = packetPath(projectRoot, PATHS.DECISIONS_RESOLVED_DIR, packet.id);
  atomicWriteJson(path, withRichFields(packet));
  return path;
}

export function readPendingContractPacket(
  projectRoot: string,
  id: string,
): PendingContractDecision | null {
  assertContractDecisionId(id);
  const path = packetPath(projectRoot, PATHS.DECISIONS_PENDING_DIR, id);
  if (!existsSync(path)) return null;
  const stored = JSON.parse(readFileSync(path, 'utf8')) as StoredPacket;
  if (stored.id === undefined) return null;
  return stored as PendingContractDecision;
}

export function writePendingContractPacket(
  projectRoot: string,
  packet: PendingContractDecision,
): void {
  assertContractDecisionId(packet.id);
  atomicWriteJson(
    packetPath(projectRoot, PATHS.DECISIONS_PENDING_DIR, packet.id),
    withRichFields(packet),
  );
}

function packetPathRelative(id: string): string {
  return join(PATHS.DECISIONS_RESOLVED_DIR, `${id}.json`);
}

function packetPath(projectRoot: string, relativeDir: string, id: string): string {
  return join(projectRoot, relativeDir, `${id}.json`);
}

function atomicWriteJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  const tempPath = `${path}.tmp`;
  writeFileSync(tempPath, `${JSON.stringify(value, null, 2)}\n`);
  renameWithRetrySync(tempPath, path);
}
