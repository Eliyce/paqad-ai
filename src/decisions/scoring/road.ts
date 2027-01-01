import type { PendingContractDecision } from '@/decisions/authoring.js';

import { autoAppliesToChange, autoEligibility } from './auto.js';
import { hostStartsAgents } from './host-agents.js';
import { canRateAgain } from './rate-again.js';
import { nextAgentFor } from './retry-brief.js';
import { retryStatus } from './retries.js';

export type RoadStepName =
  'earlier-answers' | 'assessor' | 'improver' | 'adjudicator' | 'auto' | 'person';

export interface RoadStep {
  step: RoadStepName;
  next: string;
  reason?: string;
  retry?: number;
  pick?: string;
}

const AGENT_RUN: Record<'assessor' | 'improver' | 'adjudicator', (id: string) => string> = {
  assessor: (id) =>
    `Start paqad-assessor for ${id}: it runs only paqad-ai decision rate-brief ${id}, then decision score.`,
  improver: (id) =>
    `Start paqad-improver for ${id}: it runs paqad-ai decision retry-brief ${id}, then decision improve. A different agent rates it next.`,
  adjudicator: (id) =>
    `Start paqad-adjudicator for ${id}: it checks the yes answers behind the stars, then runs paqad-ai decision adjudicate.`,
};

const whenItFails = (id: string): string =>
  ` If it cannot start or returns nothing, start one more. If that one fails too, run paqad-ai decision check ${id} --early '<what failed>' and ask the person in this turn. Do not do its work yourself.`;

function agentStep(
  step: 'assessor' | 'improver' | 'adjudicator',
  id: string,
  auto: boolean,
  extra: Partial<RoadStep> = {},
): RoadStep {
  return { step, next: `${AGENT_RUN[step](id)}${auto ? whenItFails(id) : ''}`, ...extra };
}

function personStep(id: string, reason?: string): RoadStep {
  return {
    step: 'person',
    next: `Ask the person: run paqad-ai decision check ${id} and show its question.`,
    ...(reason ? { reason } : {}),
  };
}

function soloStep(packet: PendingContractDecision): RoadStep {
  return packet.score_check?.status === 'required'
    ? {
        step: 'assessor',
        next: `Rate ${packet.id} yourself: run only paqad-ai decision rate-brief ${packet.id}, then decision score.`,
        reason: 'The question is not rated yet.',
      }
    : personStep(
        packet.id,
        'This host cannot start separate agents, so no other agent could check the rating.',
      );
}

function ratingStep(
  projectRoot: string,
  packet: PendingContractDecision,
  auto: boolean,
): RoadStep | null {
  const { id } = packet;
  const agent = nextAgentFor(packet);
  if (agent === 'assessor') {
    return agentStep('assessor', id, auto, {
      reason:
        packet.scores === undefined
          ? 'The question is not rated yet.'
          : 'The improved options are not rated yet.',
    });
  }
  if (canRateAgain(projectRoot, packet)) {
    return agentStep('assessor', id, auto, {
      reason: 'The saved rating has no agent id, so one new rating is needed.',
    });
  }
  if (agent !== 'improver') return null;
  const { retriesUsed, retriesLeft } = retryStatus(packet.scores, packet.retries);
  return agentStep('improver', id, auto, {
    retry: retriesUsed + 1,
    reason: `An option is below 4 stars and ${retriesLeft} of 3 retries are left.`,
  });
}

export function decisionRoad(
  projectRoot: string,
  packet: PendingContractDecision,
  env: NodeJS.ProcessEnv = process.env,
): RoadStep {
  const { id } = packet;
  const auto = autoAppliesToChange(projectRoot, packet.change, env);
  if (packet.earlier_check?.status === 'required') {
    return {
      step: 'earlier-answers',
      next: `Before asking, run paqad-ai decision check ${id}, read up to 5 with --read where it lists titles, then run paqad-ai decision suggest ${id}.`,
      reason: 'Earlier answers have to be checked first.',
    };
  }
  if (auto && packet.fixed !== true && !hostStartsAgents(projectRoot)) return soloStep(packet);
  const rating = ratingStep(projectRoot, packet, auto);
  if (rating !== null) return rating;
  if (!auto) return personStep(id);
  const verdict = autoEligibility(projectRoot, packet, env);
  if (verdict.eligible) {
    return {
      step: 'auto',
      next: `Run paqad-ai decision auto ${id}.`,
      reason: 'The question is ready for auto.',
      pick: verdict.pick,
    };
  }
  if (verdict.last_check_due) {
    return agentStep('adjudicator', id, auto, { reason: verdict.reason });
  }
  return personStep(id, verdict.reason);
}

export function stepLeft(projectRoot: string, packet: PendingContractDecision): RoadStep | null {
  if (!autoAppliesToChange(projectRoot, packet.change)) return null;
  const road = decisionRoad(projectRoot, packet);
  return road.step === 'person' ? null : road;
}

export interface NextStep {
  step: RoadStepName;
  next: string;
  reason?: string;
}

export function nextStepFields(
  projectRoot: string,
  packet: PendingContractDecision,
): { next_step?: NextStep } {
  if (!autoAppliesToChange(projectRoot, packet.change)) return {};
  const { step, next, reason } = decisionRoad(projectRoot, packet);
  return { next_step: { step, next, ...(reason ? { reason } : {}) } };
}
