import type { SpecChoice, SpecChoices } from '@/core/types/feature-spec.js';

import type { RequestAddition } from '@/spec-pipeline/run-store.js';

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

function decisionBlocker(
  choiceId: string,
  id: string,
  key: string | null,
  fact: DecisionFact | undefined,
): string | null {
  if (fact === undefined) return `${choiceId} names ${id}, but there is no such decision.`;
  if (fact.state === 'unreadable') {
    return `${choiceId} names ${id}, but its decision file cannot be read. Put the file back first.`;
  }
  if (fact.state === 'open') {
    return `${choiceId} names ${id}, which is not answered yet. Answer it first.`;
  }
  if (fact.state === 'overruled') {
    return `${choiceId} names ${id}, which was overruled by ${fact.overruled_by}. Name that decision instead.`;
  }
  if (key === fact.chosen) return null;
  return key === null
    ? `${choiceId} names ${id} without its option. Add the chosen option key: ${fact.chosen}.`
    : `${choiceId} says ${id} chose "${key}", but it was answered with "${fact.chosen}".`;
}

function sourceBlocker(choice: SpecChoice, facts: ChoiceFacts): string | null {
  const { choice_id: id, source } = choice;
  if (source === null) {
    return `${id} has no source. End the line with one of: "Source: D-<id>, <option key>.", 'Source: request, "<exact words>".' or "Source: RL-<rule id>.". If nothing settles it, ask it with paqad-ai decision create.`;
  }
  if (source.kind === 'decision') {
    return decisionBlocker(
      id,
      source.decision_id,
      source.option_key,
      facts.decisions[source.decision_id],
    );
  }
  if (source.kind === 'rule') {
    return facts.rules.has(source.rule_id.toLowerCase())
      ? null
      : `${id} names the rule ${source.rule_id}, but this project has no such rule.`;
  }
  if (facts.request === null) return `${id} quotes the request. ${facts.request_missing}`;
  return requestHolds(facts.request, source.quote)
    ? null
    : `${id} quotes "${source.quote}", but these words are not in the saved request.`;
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
