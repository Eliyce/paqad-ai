import { readContractDecisions, type ResolvedContractDecision } from '@/decisions/authoring.js';
import { overruledBy } from '@/decisions/overrule.js';
import { featureChangeKey } from '@/feature-evidence/paths.js';

import type { AnsweredChoice } from './answer-text.js';

export const SEARCH_ORIGIN = 'choice-search';

export function answeredChoice(
  packet: Pick<ResolvedContractDecision, 'id' | 'title' | 'options'> & {
    origin?: string;
    answered_at?: string;
    overrules?: string;
  },
  chosen: string,
): AnsweredChoice {
  const option = packet.options.find((entry) => entry.option_key === chosen);
  return {
    decision_id: packet.id,
    question: packet.title,
    option_key: chosen,
    label: option?.label ?? chosen,
    spec_edits: option?.spec_edits,
    from_search: packet.origin === SEARCH_ORIGIN,
    answered_at: packet.answered_at,
    overrules: packet.overrules,
  };
}

export interface AnsweredPacket {
  title?: string;
  question?: string;
  chosen?: string;
  resolved_at?: string;
  human_response?: { chosen_option_key?: string | null; responded_at?: string } | null;
}

export const chosenOption = (packet: AnsweredPacket): string | null =>
  packet.chosen ?? packet.human_response?.chosen_option_key ?? null;

export const answeredAt = (packet: AnsweredPacket): string =>
  packet.resolved_at ?? packet.human_response?.responded_at ?? '';

export const questionOf = (packet: AnsweredPacket): string => packet.title ?? packet.question ?? '';

export const writesSpecLines = (answer: AnsweredChoice): boolean =>
  answer.from_search || (answer.spec_edits?.length ?? 0) > 0;

export function answeredChoices(
  projectRoot: string,
  dirName: string,
): { answers: AnsweredChoice[]; overruled: AnsweredChoice[] } {
  const change = featureChangeKey(dirName);
  const answers: AnsweredChoice[] = [];
  const overruled: AnsweredChoice[] = [];
  for (const { packet, status } of readContractDecisions(projectRoot)) {
    const answered = packet as unknown as ResolvedContractDecision;
    const chosen = chosenOption(answered);
    if (status !== 'resolved' || packet.change !== change || chosen === null) continue;
    const answer = answeredChoice(
      { ...answered, title: questionOf(answered), answered_at: answeredAt(answered) },
      chosen,
    );
    if (!writesSpecLines(answer)) continue;
    (overruledBy(projectRoot, packet.id) === null ? answers : overruled).push(answer);
  }
  return { answers, overruled };
}
