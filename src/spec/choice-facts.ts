import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { PATHS } from '@/core/constants/paths.js';
import type { SpecChoices } from '@/core/types/feature-spec.js';
import { overruledBy } from '@/decisions/overrule.js';
import { readExistingRules } from '@/rules-discovery/proposal.js';
import { readRequest, REQUEST_NOT_SAVED, savedRequest } from '@/spec-pipeline/run-store.js';

import type { ChoiceFacts, DecisionFact } from './choice-blockers.js';
import { chosenOption, type AnsweredPacket } from './choice-answers.js';
import type { SearchFacts } from './search-blockers.js';

export function decisionFact(projectRoot: string, id: string): DecisionFact | null {
  const answered = join(projectRoot, PATHS.DECISIONS_RESOLVED_DIR, `${id}.json`);
  if (existsSync(answered)) {
    const packet = JSON.parse(readFileSync(answered, 'utf8')) as AnsweredPacket;
    const overruled = overruledBy(projectRoot, id);
    return {
      state: overruled === null ? 'answered' : 'overruled',
      chosen: chosenOption(packet),
      overruled_by: overruled,
    };
  }
  return existsSync(join(projectRoot, PATHS.DECISIONS_PENDING_DIR, `${id}.json`))
    ? { state: 'open', chosen: null, overruled_by: null }
    : null;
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
    request_missing: REQUEST_NOT_SAVED,
    decisions,
    rules: new Set(
      sources.some((source) => source?.kind === 'rule')
        ? readExistingRules(projectRoot).map((rule) => rule.rule_id.toLowerCase())
        : [],
    ),
  };
}
