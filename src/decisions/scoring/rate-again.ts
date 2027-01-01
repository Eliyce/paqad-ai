import type { PendingContractDecision } from '@/decisions/authoring.js';

import { improvementsProven } from './agent-roles.js';
import { autoAppliesToChange } from './auto.js';
import { MAX_REFUSED_ATTEMPTS } from './score-check-state.js';

export function canRateAgain(projectRoot: string, packet: PendingContractDecision): boolean {
  return (
    packet.scores !== undefined &&
    packet.score_check?.not_rated === undefined &&
    !packet.score_check?.rated_by &&
    packet.improvement?.status !== 'waiting' &&
    packet.sensitive?.sensitive !== true &&
    packet.retries?.rated_again !== true &&
    (packet.retries?.refused_without_id ?? 0) < MAX_REFUSED_ATTEMPTS &&
    improvementsProven(packet) &&
    autoAppliesToChange(projectRoot, packet.change)
  );
}
