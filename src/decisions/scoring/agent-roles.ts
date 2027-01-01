import type { PendingContractDecision } from '@/decisions/authoring.js';

import type { PacketIndependence } from './types.js';

export interface AgentRoles {
  raised: string[];
  improved: string[];
  rated: string[];
  checked: string[];
}

function named(ids: readonly (string | undefined)[]): string[] {
  return ids.filter((id): id is string => typeof id === 'string' && id !== '');
}

export function agentRoles(packet: PendingContractDecision): AgentRoles {
  return {
    raised: named([packet.opened_by]),
    improved: named([...(packet.retries?.improvers ?? []), packet.improvement?.agent]),
    rated: named([...(packet.retries?.raters ?? []), packet.score_check?.rated_by]),
    checked: named([...(packet.retries?.adjudicators ?? []), packet.adjudication?.agent_id]),
  };
}

export function improvementsProven(packet: PendingContractDecision): boolean {
  const retries = packet.retries;
  return retries?.solo !== true && (retries?.improvers ?? []).length >= (retries?.count ?? 0);
}

export function withIndependence(packet: PendingContractDecision): PendingContractDecision {
  return {
    ...packet,
    retries: {
      ...(packet.retries ?? { count: 0, rounds: [], replaced: [] }),
      independence: independenceOf(packet),
    },
  };
}

export function independenceOf(packet: PendingContractDecision): PacketIndependence {
  const reasons: string[] = [];
  const count = packet.retries?.count ?? 0;
  if (packet.retries?.solo === true) {
    reasons.push('The raising agent improved and rated it, so there was no second agent.');
  }
  if ((packet.retries?.improvers ?? []).length < count) {
    reasons.push(
      'An agent id was missing for an improvement, so a different agent could not be proven.',
    );
  }
  if (!packet.score_check?.rated_by) {
    reasons.push(
      `The ${count === 0 ? 'first' : 'last'} rating had no agent id, so a different agent could not be proven.`,
    );
  }
  if (packet.adjudication?.status === 'done' && !packet.adjudication.agent_id) {
    reasons.push('The last check had no agent id, so a different agent could not be proven.');
  }
  return { independent: reasons.length === 0, reasons };
}
