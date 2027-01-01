import type { SpecChoice, SpecChoices } from '@/core/types/feature-spec.js';

import type { RequestAddition } from '@/spec-pipeline/run-store.js';

import { askChoiceStep, searchesUsedUp } from './choice-record.js';
import type { SearchFacts } from './search-blockers.js';
import { CHOICE_LINE_FORMS, NO_CHOICES_FORM } from './spec-choices.js';

export interface DecisionFact {
  state: 'open' | 'answered' | 'overruled' | 'unreadable';
  chosen: string | null;
  overruled_by: string | null;
}

export interface ChoiceFacts {
  request: string | null;
  request_additions: readonly RequestAddition[];
  request_missing: string;
  decisions: Readonly<Record<string, DecisionFact>>;
  rules: ReadonlySet<string>;
  search: SearchFacts;
}

function squeezed(text: string): string {
  return text.replace(/\s+/gu, ' ').trim();
}

export function requestHolds(request: string, quote: string): boolean {
  return squeezed(request).includes(squeezed(quote));
}

interface Problem {
  says: string;
  fix?: string;
  keeps_line?: true;
}

function decisionProblem(
  choiceId: string,
  id: string,
  key: string | null,
  fact: DecisionFact | undefined,
): Problem | null {
  const says = `${choiceId} names ${id}`;
  if (fact === undefined) return { says: `${says}, but there is no such decision.` };
  if (fact.state === 'unreadable') {
    return {
      says: `${says}, but its decision file cannot be read.`,
      fix: 'Put the file back first.',
      keeps_line: true,
    };
  }
  if (fact.state === 'open') {
    return {
      says: `${says}, which is not answered yet.`,
      fix: `Answer ${id} first.`,
      keeps_line: true,
    };
  }
  if (fact.state === 'overruled') {
    return {
      says: `${says}, which was overruled by ${fact.overruled_by}.`,
      fix: 'Name that decision instead.',
    };
  }
  if (key === fact.chosen) return null;
  return key === null
    ? {
        says: `${says} without its option.`,
        fix: `Add the chosen option key: ${fact.chosen}.`,
      }
    : { says: `${choiceId} says ${id} chose "${key}", but it was answered with "${fact.chosen}".` };
}

function sourceProblem(choice: SpecChoice, facts: ChoiceFacts): Problem | null {
  const { choice_id: id, source } = choice;
  if (source === null) {
    return {
      says: `${id} has no source.`,
      fix: `End the line with one of: "Source: D-<id>, <option key>.", 'Source: request, "<exact words>".' or "Source: RL-<rule id>.". If nothing settles it, ask it with paqad-ai decision create.`,
    };
  }
  if (source.kind === 'decision') {
    return decisionProblem(
      id,
      source.decision_id,
      source.option_key,
      facts.decisions[source.decision_id],
    );
  }
  if (source.kind === 'rule') {
    return facts.rules.has(source.rule_id.toLowerCase())
      ? null
      : { says: `${id} names the rule ${source.rule_id}, but this project has no such rule.` };
  }
  if (facts.request === null) {
    return { says: `${id} quotes the request.`, fix: facts.request_missing, keeps_line: true };
  }
  return requestHolds(facts.request, source.quote)
    ? null
    : {
        says: `${id} quotes "${source.quote}", but these words are not in the saved request.`,
      };
}

function sourceBlocker(choice: SpecChoice, facts: ChoiceFacts): string | null {
  const problem = sourceProblem(choice, facts);
  if (problem === null) return null;
  const { record, request_changed: changed } = facts.search;
  const usedUp = record !== null && !changed && searchesUsedUp(record);
  const fix = usedUp && !problem.keeps_line ? askChoiceStep(choice.choice_id) : problem.fix;
  return fix === undefined ? problem.says : `${problem.says} ${fix}`;
}

export function missingListBlocker(facts: ChoiceFacts): string {
  return [
    'The spec does not list its choices. Add one line for each choice, or the last line when there was none:',
    ...[...CHOICE_LINE_FORMS, NO_CHOICES_FORM].map((form) => `     ${form}`),
    ...(facts.request === null ? [facts.request_missing] : []),
    facts.search.run_search,
  ].join('\n');
}

export function choiceBlockers(choices: SpecChoices, facts: ChoiceFacts): string[] {
  const { listed, none } = choices;
  if (listed.length === 0) return none === null ? [missingListBlocker(facts)] : [];
  const ids = listed.map((choice) => choice.choice_id);
  const twice = [...new Set(ids.filter((id, index) => ids.indexOf(id) !== index))];
  return [
    ...(none === null
      ? []
      : ['The spec lists choices and also has a "No choices:" line. Keep one of them.']),
    ...twice.map((id) => `${id} is used for two choices. Give each choice its own number.`),
    ...listed.flatMap((choice) => sourceBlocker(choice, facts) ?? []),
  ];
}
