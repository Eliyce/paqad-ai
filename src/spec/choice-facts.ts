import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { PATHS } from '@/core/constants/paths.js';
import type { SpecChoices } from '@/core/types/feature-spec.js';
import { overruledBy } from '@/decisions/overrule.js';
import { readExistingRules } from '@/rules-discovery/proposal.js';
import {
  readRequest,
  REQUEST_NOT_SAVED,
  requestProblem,
  savedRequest,
} from '@/spec-pipeline/run-store.js';

import type { ChoiceFacts, DecisionFact } from './choice-blockers.js';
import { chosenOption, type AnsweredPacket } from './choice-answers.js';
import type { FoundChoice } from './choice-record.js';
import type { SearchFacts } from './search-blockers.js';

const UNREADABLE: DecisionFact = { state: 'unreadable', chosen: null, overruled_by: null };

function readDecisionFile(path: string): AnsweredPacket | null {
  try {
    const packet: unknown = JSON.parse(readFileSync(path, 'utf8'));
    return typeof packet === 'object' ? packet : null;
  } catch {
    return null;
  }
}

export function decisionFact(projectRoot: string, id: string): DecisionFact | null {
  const answered = join(projectRoot, PATHS.DECISIONS_RESOLVED_DIR, `${id}.json`);
  if (existsSync(answered)) {
    const packet = readDecisionFile(answered);
    const chosen = packet === null ? null : chosenOption(packet);
    if (chosen === null) return UNREADABLE;
    const overruled = overruledBy(projectRoot, id);
    return {
      state: overruled === null ? 'answered' : 'overruled',
      chosen,
      overruled_by: overruled,
    };
  }
  const open = join(projectRoot, PATHS.DECISIONS_PENDING_DIR, `${id}.json`);
  if (!existsSync(open)) return null;
  return readDecisionFile(open) === null
    ? UNREADABLE
    : { state: 'open', chosen: null, overruled_by: null };
}

export type FoundState = 'settled' | 'open' | 'waiting' | 'lost';

export function foundState(
  projectRoot: string,
  found: Pick<FoundChoice, 'decision_id' | 'waits_for' | 'settled'>,
): FoundState {
  if (found.settled) return 'settled';
  if (found.decision_id === null) {
    const waits = found.waits_for === null ? null : decisionFact(projectRoot, found.waits_for);
    return waits?.state === 'open' ? 'waiting' : 'lost';
  }
  const state = decisionFact(projectRoot, found.decision_id)?.state ?? 'unreadable';
  if (state === 'open') return 'open';
  return state === 'unreadable' ? 'lost' : 'settled';
}

export function readChoiceFacts(
  projectRoot: string,
  dirName: string | null,
  choices: SpecChoices,
  search: SearchFacts,
): ChoiceFacts {
  const sources = choices.listed.map((choice) => choice.source);
  const decisions: Record<string, DecisionFact> = {};
  for (const source of sources) {
    if (source?.kind !== 'decision') continue;
    const fact = decisionFact(projectRoot, source.decision_id);
    if (fact !== null) decisions[source.decision_id] = fact;
  }
  const saved = dirName === null ? null : savedRequest(projectRoot, dirName);
  return {
    request: saved === null ? null : readRequest(projectRoot, dirName!),
    request_additions: saved?.additions ?? [],
    search,
    request_missing:
      (dirName === null ? null : requestProblem(projectRoot, dirName)) ?? REQUEST_NOT_SAVED,
    decisions,
    rules: new Set(
      sources.some((source) => source?.kind === 'rule')
        ? readExistingRules(projectRoot).map((rule) => rule.rule_id.toLowerCase())
        : [],
    ),
  };
}
