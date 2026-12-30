import { currentDisplayName } from '@/bundle/current.js';
import { DecisionStore } from '@/planning/decision-store.js';

import { AI_RESPONDER, HUMAN_RESPONDER } from './decided-by.js';

export interface StoreAiAnswer {
  decisionId: string;
  chosen: string;
  at: string;
  note: string;
  responder?: string;
}

export function assertMarkedAsAi(responder: string): string {
  const name = responder.trim();
  if (name === '' || name.toLowerCase() === HUMAN_RESPONDER) {
    throw new Error(
      `An answer an agent or ${currentDisplayName()} records is marked as AI, never as human.`,
    );
  }
  return name;
}

export function answerStorePacketAsAi(projectRoot: string, answer: StoreAiAnswer): string {
  const responder = assertMarkedAsAi(answer.responder ?? AI_RESPONDER);
  return new DecisionStore(projectRoot).resolve({
    decisionId: answer.decisionId,
    humanResponse: {
      chosen_option_key: answer.chosen,
      intent: 'delegated',
      explanation_rounds_used: 0,
      responded_at: answer.at,
      responded_by: responder,
      carry_over_scope: 'none',
      note: answer.note,
    },
  });
}
