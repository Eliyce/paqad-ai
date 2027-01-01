import type {
  FeatureSpec,
  FrozenSearch,
  SpecChoice,
  SpecChoices,
} from '@/core/types/feature-spec.js';
import type { RequestAddition } from '@/spec-pipeline/run-store.js';

import type { FoundState } from './choice-facts.js';
import {
  ASK_COMMAND,
  askChoiceStep,
  MAX_FOLLOW_UPS,
  searchesUsedUp,
  type ChoiceRecord,
  type SearchLine,
} from './choice-record.js';
import { lineQuotes, usedUpMessage, type SpecState } from './choice-search.js';
import { requestHolds } from './choice-blockers.js';

export interface UnansweredChoice {
  question: string;
  decision_id: string | null;
  waits_for: string | null;
  state: Exclude<FoundState, 'settled'>;
  asked?: boolean;
}

export interface SearchFacts {
  record: ChoiceRecord | null;
  request_changed: boolean;
  state: SpecState | null;
  unanswered: UnansweredChoice[];
  run_search: string;
  signed_by: string | null;
}

export const ASK_AGAIN_COMMAND = 'paqad-ai spec choices brief';

const words = (text: string): string => (text === '' ? '' : ` The spec says "${text}".`);

const askOr = (id: string, record: ChoiceRecord, other: string): string =>
  searchesUsedUp(record)
    ? askChoiceStep(id)
    : `${other} Or run ${ASK_COMMAND} with "choice_id": "${id}"; its answer needs no search.`;

function verdictBlockers(choices: SpecChoices, record: ChoiceRecord): string[] {
  return choices.listed.flatMap(({ choice_id: id, source }) => {
    if (source?.kind === 'request') {
      const { verdict, spec_words } = record.quotes[id]!;
      return verdict === 'yes'
        ? []
        : [
            `${id} quotes "${source.quote}", and the search says ${verdict === 'no' ? 'it does not settle' : 'it is not sure it settles'} this choice.${words(spec_words)} ${askOr(id, record, 'Change the spec line; the next search judges it again.')}`,
          ];
    }
    if (source?.kind !== 'decision') return [];
    const found = record.decisions[source.decision_id];
    if (found === undefined || found.verdict === 'same') return [];
    return [
      `${id}: the search says the spec ${found.verdict === 'differs' ? 'differs from' : 'may differ from'} the chosen option of ${source.decision_id}.${words(found.spec_words)} ${askOr(id, record, 'Make the spec say what the chosen option says; the next search judges it again.')}`,
    ];
  });
}

function dueBlockers(choices: SpecChoices, state: SpecState): string[] {
  const due = new Set([
    ...state.quotes_due.map((entry) => entry.choice_id),
    ...choices.listed.flatMap(({ choice_id: id, source }) =>
      source?.kind === 'decision' && state.decisions_due.includes(source.decision_id) ? [id] : [],
    ),
  ]);
  return [...due].map(
    (id) =>
      `${id} has no verdict for the spec as it is now, and the ${MAX_FOLLOW_UPS} searches after the first one are used. ${askChoiceStep(id)}`,
  );
}

export function confirmList(spec: FeatureSpec, record: ChoiceRecord): string {
  const choices = spec.choices!;
  return [
    'The agent that wrote the spec also searched it, so a person confirms this list with the one sign-off. Show it, then freeze with --confirm-invariants --signed-off-by <name>:',
    ...choices.listed.map((choice) => `     ${choice.choice_id}: ${choice.text}`),
    ...(choices.none === null ? [] : [`     No choices: ${choices.none}`]),
    ...record.read_as_settled.map((entry) => `     Read as settled: ${entry.text} (${entry.why})`),
    ...spec.invariants.map((entry) => `     ${entry.invariant_id}: ${entry.statement}`),
  ].join('\n');
}

function unansweredLine(found: UnansweredChoice): string {
  const start = `${found.asked ? 'You asked' : 'The search found'} "${found.question}".`;
  if (found.state === 'waiting') return `${start} It waits until ${found.waits_for} is answered.`;
  if (found.state === 'open') {
    return `${start} Answer ${found.decision_id} first; its answer writes the spec lines.`;
  }
  const lost =
    found.decision_id === null
      ? found.waits_for === null
        ? 'It has no decision.'
        : `It waited for ${found.waits_for}, which is not open any more, so it is due now.`
      : `The decision file of ${found.decision_id} is missing or cannot be read. Put the file back, or ask the question again.`;
  return `${start} ${lost} To ask it again, run: ${ASK_AGAIN_COMMAND}`;
}

export function searchBlockers(spec: FeatureSpec, facts: SearchFacts): string[] {
  const { record, state } = facts;
  if (record === null || state === null) return [facts.run_search];
  if (facts.request_changed) {
    return [`The saved request changed, so the whole spec is searched again. ${facts.run_search}`];
  }
  if (facts.unanswered.length > 0) {
    return facts.unanswered.map(unansweredLine);
  }
  const changed = [...state.unread, ...state.removed];
  const due = [...state.quotes_due.map((entry) => entry.choice_id), ...state.decisions_due];
  if (changed.length + due.length > 0) {
    if (searchesUsedUp(record)) {
      return changed.length > 0 ? [usedUpMessage(state)] : dueBlockers(spec.choices!, state);
    }
    return [
      `${changed.length > 0 ? `The spec changed after the search: ${lineQuotes(changed)}.` : `The search has no verdict for ${due.join(', ')}.`} ${facts.run_search}`,
    ];
  }
  const verdicts = verdictBlockers(spec.choices!, record);
  if (verdicts.length > 0) return verdicts;
  const separate = record.runs.every((run) => run.separate);
  return separate || facts.signed_by !== null ? [] : [confirmList(spec, record)];
}

function additionFor(
  choice: SpecChoice,
  first: string,
  additions: readonly RequestAddition[],
): RequestAddition | undefined {
  const { source } = choice;
  if (source?.kind !== 'request' || requestHolds(first, source.quote)) return undefined;
  let text = first;
  return additions.find((addition) => {
    text += addition.text;
    return requestHolds(text, source.quote);
  });
}

export function frozenChoices(
  choices: SpecChoices,
  record: ChoiceRecord,
  request: { first: string; additions: readonly RequestAddition[] },
  signedBy: string,
  kept: readonly SearchLine[] = [],
): SpecChoices {
  const separate = record.runs.every((run) => run.separate);
  const search: FrozenSearch = {
    separate,
    writer_known: record.runs.every((run) => run.writer_known),
    runs: record.runs.length,
    searched_at: record.runs.at(-1)!.at,
    confirmed_by: separate ? null : signedBy,
    lines_added_later: [...record.added, ...kept].map((line) => line.text.trim()),
    read_as_settled: record.read_as_settled,
  };
  return {
    none: choices.none,
    listed: choices.listed.map((choice) => {
      const { source } = choice;
      const verdict =
        source?.kind === 'request'
          ? record.quotes[choice.choice_id]?.verdict
          : source?.kind === 'decision'
            ? (record.decisions[source.decision_id]?.verdict ?? 'same')
            : undefined;
      const added = additionFor(choice, request.first, request.additions);
      return {
        ...choice,
        ...(verdict === undefined ? {} : { verdict }),
        ...(added ? { added_later: { at: added.at, agent_id: added.agent_id } } : {}),
      };
    }),
    search,
  };
}
