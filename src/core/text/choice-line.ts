export const CHOICE_LINE = /^\s*(?:[-*+]\s+)?(?:\*\*)?(CH-\d+)(?:\*\*)?\s*[:.)-]?\s*(.*)$/u;

export const NO_CHOICES_LINE = /^\s*(?:[-*+]\s+)?(?:\*\*)?No choices:(?:\*\*)?\s*(.*\S)\s*$/iu;

const REQUEST_SOURCE_TEXT = /\s*\bSource:\s*request\b.*$/isu;
const ANY_SOURCE_TEXT = /\s*\bSource:.*$/iu;

export function withoutRequestSource(text: string): string {
  return text.replace(REQUEST_SOURCE_TEXT, '').trim();
}

export function sharedLineText(line: string): string {
  const choice = CHOICE_LINE.exec(line);
  return choice ? choice[2]!.replace(ANY_SOURCE_TEXT, '').trim() : withoutRequestSource(line);
}

export function isChoiceLine(line: string): boolean {
  return CHOICE_LINE.test(line) || NO_CHOICES_LINE.test(line);
}
