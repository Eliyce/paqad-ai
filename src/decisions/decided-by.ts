import { isDecidedBy, type DecidedBy, type ReviewState } from '@/planning/decision-packet.js';

export const AI_RESPONDER = 'paqad-agent';
export const HUMAN_RESPONDER = 'human';

export interface AnswerProbe {
  decided_by?: unknown;
  review?: unknown;
  responded_by?: unknown;
  human_response?: { responded_by?: unknown };
}

export const UNPROVEN_AGENT = 'unproven';

export function resolverIdentity(
  env: NodeJS.ProcessEnv = process.env,
  agentContextDetected = false,
): DecidedBy {
  const agentId = env.SE_AGENT_ID?.trim();
  const flagged = env.PAQAD_DECIDED_BY?.trim().toLowerCase() === 'ai';
  const workstream = Boolean(env.SE_WORKSTREAM?.trim());
  if (!agentId && !flagged) {
    if (workstream || agentContextDetected) return { kind: 'ai', agent: UNPROVEN_AGENT };
    return { kind: 'human' };
  }
  const agent = env.PAQAD_DECIDED_AGENT?.trim() || (agentId ? 'stage-agent' : 'agent');
  const model = env.PAQAD_DECIDED_MODEL?.trim();
  return { kind: 'ai', agent, ...(model ? { model } : {}) };
}

export function responderFor(by: DecidedBy): string {
  return by.kind === 'ai' ? AI_RESPONDER : HUMAN_RESPONDER;
}

export function isAiAnswer(packet: AnswerProbe): boolean {
  if (isDecidedBy(packet.decided_by) && packet.decided_by.kind === 'ai') return true;
  return (
    packet.human_response?.responded_by === AI_RESPONDER || packet.responded_by === AI_RESPONDER
  );
}

export function reviewStateOf(packet: AnswerProbe): ReviewState | null {
  if (!isAiAnswer(packet)) return null;
  const review = packet.review;
  return review === 'accepted' || review === 'overruled' ? review : 'not reviewed';
}

export function aiAnswerReusable(packet: AnswerProbe): boolean {
  const state = reviewStateOf(packet);
  return state === null || state === 'accepted';
}
