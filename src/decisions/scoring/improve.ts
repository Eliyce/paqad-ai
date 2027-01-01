import {
  readPendingContractPacket,
  writePendingContractPacket,
  type PendingContractDecision,
} from '@/decisions/authoring.js';

import { provenAgentId } from '@/decisions/rating-agents.js';
import { readSpecEdits } from '@/decisions/spec-edits.js';
import type { SpecEdit } from '@/planning/decision-packet.js';

import { agentRoles } from './agent-roles.js';
import { OPTION_NAME_MAX, assertWithin } from './limits.js';
import { resultingOptions, type ResultingOption } from './improvement.js';
import { withPacketLock } from './packet-lock.js';
import { MAX_RETRIES, retryStatus } from './retries.js';
import { plainText } from './score-check.js';
import { isUnscoredCategory } from './score-check-state.js';
import { NotYetRefusal } from './score.js';
import type { ImprovedOption, PacketImprovement, ReplacedOptionInput } from './types.js';

const MIN_OPTIONS = 2;
const MAX_OPTIONS = 5;

const ANSWER_KEYS = new Set([
  'answers',
  'answer',
  'lenses',
  'lens',
  'evidence',
  'score',
  'scores',
  'stars',
  'star',
  'rating',
  'recommendation',
  'recommended',
  'ranking',
  'yes',
  'no',
  'checks',
  'missed',
]);

export interface ImproveOptions {
  agentId?: string | undefined;
  solo?: boolean;
  now?: () => Date;
}

export interface ImproveOutcome {
  id: string;
  improvement: 'waiting';
  retry_number: number;
  next: 'assessor';
  independent: boolean;
}

function assertNoAnswers(value: unknown, path: string): void {
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertNoAnswers(item, `${path}[${index}]`));
    return;
  }
  if (typeof value !== 'object' || value === null) return;
  for (const [key, item] of Object.entries(value)) {
    if (ANSWER_KEYS.has(key)) {
      throw new NotYetRefusal(
        `${path}.${key} is an answer. An improvement holds options only: the improver never answers a check, scores or ranks.`,
      );
    }
    assertNoAnswers(item, `${path}.${key}`);
  }
}

function parse(raw: unknown): { options: unknown[]; replaced: unknown[] } {
  if (
    typeof raw !== 'object' ||
    raw === null ||
    !Array.isArray((raw as { options?: unknown }).options)
  ) {
    throw new NotYetRefusal('The improvement file must be an object with an options list.');
  }
  const file = raw as { options: unknown[]; replaced?: unknown };
  if (file.replaced !== undefined && !Array.isArray(file.replaced)) {
    throw new NotYetRefusal('replaced must be a list.');
  }
  return { options: file.options, replaced: (file.replaced as unknown[] | undefined) ?? [] };
}

function specEdits(field: string, value: unknown): SpecEdit[] {
  try {
    return readSpecEdits(field, value);
  } catch (error) {
    throw new NotYetRefusal((error as Error).message);
  }
}

function assertSpecEditsGiven(
  packet: PendingContractDecision,
  improved: readonly ImprovedOption[],
  resulting: readonly ResultingOption[],
): void {
  if (!packet.options.some((option) => option.spec_edits !== undefined)) return;
  for (const option of improved) {
    const changed = resulting.find((entry) => entry.option_key === option.option_key)?.changed;
    if (changed && option.spec_edits === undefined) {
      throw new NotYetRefusal(
        `Option ${option.option_key} changed, so give its spec_edits: the exact spec lines that fit it now.`,
      );
    }
  }
}

function build(
  packet: PendingContractDecision,
  raw: unknown,
  options: ImproveOptions,
): PacketImprovement {
  const file = parse(raw);
  const known = new Set(packet.options.map((entry) => entry.option_key));
  const improved: ImprovedOption[] = file.options.map((entry, index) => {
    const field = `options[${index}]`;
    if (typeof entry !== 'object' || entry === null) {
      throw new NotYetRefusal(`${field} must be an object.`);
    }
    const item = entry as Record<string, unknown>;
    if (typeof item.option_key !== 'string' || item.option_key.trim() === '') {
      throw new NotYetRefusal(`${field} has no option_key.`);
    }
    const label = plainText(`${field}.label`, item.label);
    assertWithin(`${field}.label`, label, OPTION_NAME_MAX);
    return {
      option_key: item.option_key.trim(),
      label,
      ...(item.description !== undefined
        ? { description: plainText(`${field}.description`, item.description) }
        : {}),
      ...(item.changed !== undefined
        ? { changed: plainText(`${field}.changed`, item.changed) }
        : {}),
      ...(item.spec_edits !== undefined
        ? { spec_edits: specEdits(`${field}.spec_edits`, item.spec_edits) }
        : {}),
    };
  });
  const keys = new Set<string>();
  for (const entry of improved) {
    if (keys.has(entry.option_key)) {
      throw new NotYetRefusal(`Option ${entry.option_key} is listed twice.`);
    }
    keys.add(entry.option_key);
  }
  const replaced: ReplacedOptionInput[] = file.replaced.map((entry, index) => {
    const item = (entry ?? {}) as Record<string, unknown>;
    const key = typeof item.option_key === 'string' ? item.option_key.trim() : '';
    if (!known.has(key)) {
      throw new NotYetRefusal(
        `replaced[${index}] names ${key || 'no option'}, which is not an option.`,
      );
    }
    if (keys.has(key)) {
      throw new NotYetRefusal(`Option ${key} is both improved and replaced.`);
    }
    return { option_key: key, why: plainText(`replaced[${index}].why`, item.why) };
  });
  const improvement: PacketImprovement = {
    status: 'waiting',
    ...(options.agentId?.trim() ? { agent: options.agentId.trim() } : {}),
    ...(options.solo === true ? { solo: true } : {}),
    options: improved,
    replaced,
    at: (options.now ?? (() => new Date()))().toISOString(),
  };
  const resulting = resultingOptions(packet.options, improvement);
  assertSpecEditsGiven(packet, improved, resulting);
  const total = resulting.length;
  if (total < MIN_OPTIONS || total > MAX_OPTIONS) {
    throw new NotYetRefusal(`A question keeps ${MIN_OPTIONS} to ${MAX_OPTIONS} options.`);
  }
  return improvement;
}

function assertNotAnotherRole(packet: PendingContractDecision, options: ImproveOptions): void {
  const claimed = (options.agentId ?? process.env.SE_AGENT_ID)?.trim();
  if (!claimed || options.solo === true) return;
  const { raised, rated, checked } = agentRoles(packet);
  if ([...raised, ...rated, ...checked].includes(claimed)) {
    throw new NotYetRefusal(
      'This agent raised, rated or checked this question. A different agent has to improve it.',
    );
  }
}

export function improveDecision(
  projectRoot: string,
  id: string,
  raw: unknown,
  options: ImproveOptions = {},
): ImproveOutcome {
  return withPacketLock(projectRoot, id, () => {
    const packet = readPendingContractPacket(projectRoot, id);
    if (packet === null) {
      throw new Error(
        `Pending decision ${id} not found, or it is not a packet that can be improved.`,
      );
    }
    if (isUnscoredCategory(packet.category) || packet.scores === undefined) {
      throw new NotYetRefusal(`${id} has no first rating yet, so there is nothing to improve.`);
    }
    const status = retryStatus(packet.scores, packet.retries);
    if (status.belowBar.length === 0) {
      throw new NotYetRefusal(
        `${id} has every option at 4 stars or more, so no retry starts and nothing is improved.`,
      );
    }
    if (status.exhausted) {
      throw new NotYetRefusal(
        `A fourth improvement is refused. The ${MAX_RETRIES} retries are used, so the top rated option stands and a person decides.`,
      );
    }
    if (packet.improvement?.status === 'waiting') {
      throw new NotYetRefusal(
        'An improvement is already waiting to be rated. Rate it before another is saved.',
      );
    }
    assertNoAnswers(raw, 'file');
    const agentId = options.agentId ?? provenAgentId(projectRoot, 'improver');
    assertNotAnotherRole(packet, options);
    const improvement = build(packet, raw, { ...options, agentId });
    writePendingContractPacket(projectRoot, { ...packet, improvement });
    return {
      id,
      improvement: 'waiting' as const,
      retry_number: status.retriesUsed + 1,
      next: 'assessor' as const,
      independent: options.solo !== true && Boolean(improvement.agent),
    };
  });
}
