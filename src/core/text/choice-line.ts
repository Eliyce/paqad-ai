export const CHOICE_LINE = /^\s*(?:[-*+]\s+)?(?:\*\*)?(CH-\d+)(?:\*\*)?\s*[:.)-]?\s*(.*)$/u;

export const NO_CHOICES_LINE = /^\s*(?:[-*+]\s+)?(?:\*\*)?No choices:(?:\*\*)?\s*(.*\S)\s*$/iu;

export function isChoiceLine(line: string): boolean {
  return CHOICE_LINE.test(line) || NO_CHOICES_LINE.test(line);
}
