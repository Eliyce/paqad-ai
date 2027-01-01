import { CHOICE_LINE } from '@/core/text/choice-line.js';
import { maskPrivateText } from '@/decisions/mask-private-text.js';

import { lineKey, type FoundChoice, type SearchLine } from './choice-record.js';
import { sharedSpecLine } from './request-words.js';

const shown = (line: string): string => maskPrivateText(sharedSpecLine(line)).trim();

export function questionContext({ heading, line, asked }: FoundChoice): string {
  if (asked === undefined) {
    return `The spec settles this, but nobody decided it. It says: ${shown(line)}`;
  }
  const { choice_line: choice, removed, kept, gone } = asked;
  const others = (lines: readonly SearchLine[]): string =>
    lines
      .filter((entry) => lineKey(entry) !== lineKey({ heading, text: line }))
      .map((entry) => `"${shown(entry.text)}"`)
      .join(', ');
  const alsoKept = others(kept);
  const alsoGone = others(gone);
  return [
    ...(line === choice
      ? []
      : [
          `${removed ? 'This line was taken out of the spec after the search' : 'The spec says now'}: "${shown(line)}"`,
        ]),
    ...(choice
      ? [`The answer replaces the choice ${CHOICE_LINE.exec(choice)![1]}: "${shown(choice)}"`]
      : []),
    ...(alsoKept ? [`The answer also settles these changed lines: ${alsoKept}`] : []),
    ...(alsoGone ? [`The answer also settles that these lines are gone: ${alsoGone}`] : []),
  ].join(' ');
}
