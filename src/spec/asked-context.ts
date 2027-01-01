import { currentDisplayName } from '@/bundle/current.js';
import { CHOICE_LINE } from '@/core/text/choice-line.js';
import type { SpecChoice } from '@/core/types/feature-spec.js';
import { readContractDecisions } from '@/decisions/authoring.js';
import { isAiAnswer, type AnswerProbe } from '@/decisions/decided-by.js';
import { maskPrivateText } from '@/decisions/mask-private-text.js';
import { sensitiveRowsFor } from '@/decisions/scoring/sensitive.js';

import { decisionNamedBy } from './answer-text.js';
import { chosenOption } from './choice-answers.js';
import { lineKey, type FoundChoice, type SearchLine } from './choice-record.js';
import { hideQuotes, sharedSpecLine } from './request-words.js';
import { extractChoices } from './spec-choices.js';

interface FoundQuestion {
  category: string;
  context: string;
}

function replacedAnswers(
  projectRoot: string,
  { line, asked }: FoundChoice,
  listed: readonly SpecChoice[],
) {
  const ids = [asked?.choice_line, asked?.removed ? line : null].flatMap(
    (text) => decisionNamedBy(text ?? '') ?? [],
  );
  const decisions = new Map(
    readContractDecisions(projectRoot).map(({ packet }) => [
      packet.id ?? (packet as { decision_id?: string }).decision_id,
      packet,
    ]),
  );
  return [...new Set(ids)].map((id) => {
    const packet = decisions.get(id);
    const key = packet === undefined ? null : chosenOption(packet);
    const label = packet?.options.find((option) => option.option_key === key)?.label ?? key;
    const who =
      packet && isAiAnswer(packet as AnswerProbe) ? `${currentDisplayName()} (AI)` : 'a person';
    return {
      category: packet?.category ?? '',
      text:
        label === null
          ? `It replaces ${id}, which has no saved answer.`
          : `It replaces ${id}, which ${who} answered with "${maskPrivateText(hideQuotes(label, listed))}".`,
    };
  });
}

export function foundQuestion(
  projectRoot: string,
  found: FoundChoice,
  markdown: string,
): FoundQuestion {
  const { heading, line, asked } = found;
  const gone = asked?.gone ?? [];
  const { listed } = extractChoices(
    [markdown, line, asked?.choice_line ?? '', ...gone.map((entry) => entry.text)].join('\n'),
  );
  const shown = (text: string): string => maskPrivateText(sharedSpecLine(text, listed)).trim();
  const category = 'intake.requirement';
  if (asked === undefined) {
    return {
      category,
      context: `The spec settles this, but nobody decided it. It says: ${shown(line)}`,
    };
  }
  const replaced = replacedAnswers(projectRoot, found, listed);
  const sensitive = replaced.find((entry) => sensitiveRowsFor(entry).length > 0);
  const { choice_line: choice, removed, kept } = asked;
  const others = (lines: readonly SearchLine[]): string =>
    lines
      .filter((entry) => lineKey(entry) !== lineKey({ heading, text: line }))
      .map((entry) => `"${shown(entry.text)}"`)
      .join(', ');
  const alsoKept = others(kept);
  const alsoGone = others(gone);
  const context = [
    ...(line === choice
      ? []
      : [
          `${removed ? 'This line was taken out of the spec after the search' : 'The spec says now'}: "${shown(line)}"`,
        ]),
    ...(choice
      ? [`The answer replaces the choice ${CHOICE_LINE.exec(choice)![1]}: "${shown(choice)}"`]
      : []),
    ...replaced.map((entry) => entry.text),
    ...(alsoKept ? [`The answer also settles these changed lines: ${alsoKept}`] : []),
    ...(alsoGone ? [`The answer also settles that these lines are gone: ${alsoGone}`] : []),
  ].join(' ');
  return { category: sensitive?.category ?? category, context };
}
