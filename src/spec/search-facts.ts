import type { FeatureSpec } from '@/core/types/feature-spec.js';
import { readContractDecisions } from '@/decisions/authoring.js';
import { shellArg } from '@/decisions/earlier-answers.js';
import { unsavedFinderRuns } from '@/decisions/rating-agents.js';
import { hostStartsAgents } from '@/decisions/scoring/host-agents.js';
import { featureChangeKey } from '@/feature-evidence/paths.js';
import {
  choiceFinderMissing,
  STAGE_AGENT_MISSING_MESSAGE,
} from '@/stage-isolation/agent-availability.js';

import { answeredChoices, SEARCH_ORIGIN } from './choice-answers.js';
import { foundState } from './choice-facts.js';
import { readChoiceRecord, requestHash, type ChoiceRecord } from './choice-record.js';
import { RECORD_COMMAND, specState } from './choice-search.js';
import type { SearchFacts, UnansweredChoice } from './search-blockers.js';

const MAX_FAILED_RUNS = 2;

function runSearch(
  projectRoot: string,
  dirName: string,
  specFile: string,
  record: ChoiceRecord | null,
): string {
  const brief = `paqad-ai spec choices brief ${shellArg(specFile)}`;
  if (!hostStartsAgents(projectRoot)) {
    return `No separate agent can run here, so search the spec yourself: run ${brief}, write the result it asks for, then run ${RECORD_COMMAND}. A person confirms the list with the sign-off.`;
  }
  if (choiceFinderMissing(projectRoot)) {
    return `The spec needs its search by paqad-choice-finder. ${STAGE_AGENT_MISSING_MESSAGE} Nobody else does this search.`;
  }
  const failed = unsavedFinderRuns(
    projectRoot,
    featureChangeKey(dirName),
    record?.runs.at(-1)?.at ?? '',
  );
  if (failed >= MAX_FAILED_RUNS) {
    return `paqad-choice-finder ran ${failed} times and ended with no saved result, so the spec stays open. Tell the person this reason. Nobody else does the search.`;
  }
  return `The spec needs a search for choices that nobody decided. Hand back and name paqad-choice-finder: the main session starts it with SE_SESSION and ${specFile}. It runs ${brief}, then ${RECORD_COMMAND}. If this session does not know that agent, start a new session and resume this change. Nobody else does this search.`;
}

function unansweredChoices(
  projectRoot: string,
  dirName: string,
  record: ChoiceRecord | null,
): UnansweredChoice[] {
  const found = record?.found ?? [];
  const known = new Set(found.map((choice) => choice.decision_id));
  const listed = found.flatMap(({ question, decision_id, waits_for, settled, asked }) => {
    const state = foundState(projectRoot, { decision_id, waits_for, settled });
    return state === 'settled'
      ? []
      : [{ question, decision_id, waits_for, state, asked: asked !== undefined }];
  });
  const change = featureChangeKey(dirName);
  const unlisted = readContractDecisions(projectRoot).filter(
    ({ packet, status }) =>
      status === 'pending' &&
      packet.origin === SEARCH_ORIGIN &&
      packet.change === change &&
      !known.has(packet.id),
  );
  return [
    ...listed,
    ...unlisted.map(({ packet }) => ({
      question: packet.title,
      decision_id: packet.id,
      waits_for: null,
      state: 'open' as const,
    })),
  ];
}

export function readSearchFacts(input: {
  projectRoot: string;
  dirName: string | null;
  spec: FeatureSpec;
  markdown: string;
  request: string | null;
  signedBy: string | null;
}): SearchFacts {
  const { projectRoot, dirName, spec, markdown, request, signedBy } = input;
  if (dirName === null) {
    return {
      record: null,
      request_changed: false,
      state: null,
      unanswered: [],
      run_search:
        'The spec needs a search for choices, and this session has no active change to save it in. Run `paqad-ai stage start planning` first, then freeze again.',
      signed_by: signedBy,
    };
  }
  const record = readChoiceRecord(projectRoot, dirName);
  const { answers, overruled } = answeredChoices(projectRoot, dirName);
  return {
    record,
    request_changed: record !== null && record.request_hash !== requestHash(request ?? ''),
    state: record === null ? null : specState(markdown, record, answers, overruled),
    unanswered: unansweredChoices(projectRoot, dirName, record),
    run_search: runSearch(projectRoot, dirName, spec.spec_file, record),
    signed_by: signedBy,
  };
}
