import type { SpecChoice, SpecChoices } from '@/core/types/feature-spec.js';

import { hideQuotes, NO_CHOICES_SHARED } from './request-words.js';

const day = (at: string): string => at.slice(0, 10);

function sourceWords({ source }: SpecChoice, local: boolean): string {
  if (source === null) return 'no source';
  if (source.kind === 'decision') return `${source.decision_id}, ${source.option_key ?? ''}`;
  if (source.kind === 'rule') return source.rule_id;
  return local ? `request, "${source.quote}"` : 'request';
}

function choiceLine(choice: SpecChoice, local: boolean, listed: readonly SpecChoice[]): string {
  const added = choice.added_later;
  return [
    `${choice.choice_id}: ${local ? choice.text : hideQuotes(choice.text, listed)}`,
    `Source: ${sourceWords(choice, local)}.`,
    ...(local && choice.verdict ? [`Search verdict: ${choice.verdict}.`] : []),
    ...(added
      ? [
          `Quotes words added to the request on ${day(added.at)} by ${added.agent_id ?? 'an unknown writer'}.`,
        ]
      : []),
  ].join(' ');
}

export function choiceLines(
  choices: SpecChoices | undefined,
  { local }: { local: boolean },
): string[] {
  if (choices === undefined) return [];
  const { search } = choices;
  return [
    ...(choices.none === null ? [] : [local ? `No choices: ${choices.none}` : NO_CHOICES_SHARED]),
    ...choices.listed.map((choice) => choiceLine(choice, local, choices.listed)),
    ...(search
      ? [
          search.separate
            ? 'Search: a separate agent searched the spec for choices nobody decided.'
            : `Search: not separate, the spec writer searched. Confirmed by ${search.confirmed_by}.`,
          ...(search.writer_known ? [] : ['The agent that wrote the spec had no id.']),
          ...(local
            ? [
                ...search.lines_added_later.map((line) => `Added after the full search: ${line}`),
                ...search.read_as_settled.map(
                  ({ text, why }) => `Read as settled: ${text} (${why})`,
                ),
              ]
            : [
                `Added after the full search: ${search.lines_added_later.length} (listed in the local record)`,
                `Read as settled: ${search.read_as_settled.length} (listed in the local record)`,
              ]),
        ]
      : []),
  ];
}
