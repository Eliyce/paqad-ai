import { ScoringRefusal } from './score.js';

export const QUESTION_MAX = 70;
export const OPTION_NAME_MAX = 40;
export const STAR_LINE_TEXT_MAX = 60;

export function lengthOf(text: string): number {
  return Array.from(text).length;
}

export function starsText(stars: number): string {
  const whole = Math.max(0, Math.min(5, Math.round(stars)));
  return '\u2605'.repeat(whole) + '\u2606'.repeat(5 - whole);
}

export function starLine(stars: number, text: string): string {
  return `${starsText(stars)} ${text}`;
}

export function assertWithin(field: string, text: string, limit: number): void {
  const used = lengthOf(text);
  if (used > limit) {
    throw new ScoringRefusal(`${field} is ${used} characters. The limit is ${limit}.`);
  }
}

export interface ShownOption {
  name: string;
  line: string;
}

export function assertShownTextFits(question: string, options: readonly ShownOption[]): void {
  assertWithin('question', question, QUESTION_MAX);
  options.forEach((option, index) => {
    assertWithin(`options[${index}].name`, option.name, OPTION_NAME_MAX);
    assertWithin(`options[${index}].line`, option.line, STAR_LINE_TEXT_MAX);
  });
}
