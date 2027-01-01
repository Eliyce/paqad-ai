import { isChoiceLine, NO_CHOICES_LINE, sharedLineText } from '@/core/text/choice-line.js';
import type { SpecChoice } from '@/core/types/feature-spec.js';

import { extractChoices } from './spec-choices.js';

const LONG_QUOTE_WORDS = 4;
const TELLING_WORDS = 2;
const HIDDEN = '[request words]';

export const NO_CHOICES_SHARED = 'No choices. The reason is in the local record.';

const wordsOf = (text: string): string[] => text.match(/[\p{L}\p{N}]+/gu) ?? [];

const isLong = (quote: string): boolean => wordsOf(quote).length >= LONG_QUOTE_WORDS;

const isTelling = (quote: string): boolean =>
  isLong(quote) ||
  wordsOf(quote).filter((word) => /^\p{L}{4,}$/u.test(word)).length >= TELLING_WORDS;

const pattern = (quote: string): RegExp =>
  new RegExp(
    `(?<![\\p{L}\\p{N}])${wordsOf(quote).join('[^\\p{L}\\p{N}]+')}(?![\\p{L}\\p{N}])`,
    'giu',
  );

const holds = (text: string, quote: string): boolean => pattern(quote).test(text);

const quotesIn = (listed: readonly SpecChoice[]): string[] =>
  listed.flatMap(({ source }) =>
    source?.kind === 'request' && isTelling(source.quote) ? [source.quote] : [],
  );

export function repeatedQuotes(text: string, markdown: string): string[] {
  const body = markdown
    .split(/\r?\n/u)
    .filter((line) => !isChoiceLine(line))
    .join('\n');
  return quotesIn(extractChoices(markdown).listed).filter(
    (quote) => holds(text, quote) && (isLong(quote) || !holds(body, quote)),
  );
}

export function hideQuotes(text: string, listed: readonly SpecChoice[]): string {
  return quotesIn(listed)
    .sort((a, b) => wordsOf(b).length - wordsOf(a).length)
    .reduce((shown, quote) => shown.replace(pattern(quote), HIDDEN), text);
}

export function sharedSpecLine(line: string, listed: readonly SpecChoice[] = []): string {
  if (NO_CHOICES_LINE.test(line)) return NO_CHOICES_SHARED;
  return hideQuotes(sharedLineText(line), [...listed, ...extractChoices(line).listed]);
}
