import { CHOICE_LINE, NO_CHOICES_LINE } from '@/core/text/choice-line.js';
import { maskPrivateText } from '@/decisions/mask-private-text.js';
import type { SpecEdit } from '@/planning/decision-packet.js';

import { parseChoiceSource } from './spec-choices.js';

export interface AnsweredChoice {
  decision_id: string;
  question: string;
  option_key: string;
  label: string;
  spec_edits: SpecEdit[] | undefined;
  from_search: boolean;
  answered_at?: string;
  overrules?: string;
}

export const CHOICES_HEADING = '## Choices';

const isHeading = (line: string): boolean => /^#{1,6} \S/u.test(line);

export function answerChoiceText(answer: AnsweredChoice): string {
  const words = (text: string) => text.replace(/\s+/gu, ' ').trim();
  const question = words(answer.question);
  const mark = /[?.!]$/u.test(question) ? '' : ':';
  return `${question}${mark} ${words(answer.label)}. Source: ${answer.decision_id}, ${answer.option_key}.`;
}

export function isAnswerChoiceLine(line: string, answers: readonly AnsweredChoice[]): boolean {
  const text = CHOICE_LINE.exec(line)?.[2];
  return text !== undefined && answers.some((answer) => answerChoiceText(answer) === text);
}

export function decisionNamedBy(line: string): string | null {
  const text = CHOICE_LINE.exec(line)?.[2];
  const source = text === undefined ? null : parseChoiceSource(text.split(/\sSource:\s*/u).at(-1)!);
  return source?.kind === 'decision' ? source.decision_id : null;
}

function sectionEnd(lines: readonly string[], start: number): number {
  let end = start + 1;
  for (let index = start + 1; index < lines.length && !isHeading(lines[index]!); index += 1) {
    if (lines[index]!.trim() !== '') end = index + 1;
  }
  return end;
}

function addUnder(lines: string[], heading: string, text: string): void {
  const start = lines.findIndex((line) => line.trimEnd() === heading);
  if (start >= 0) {
    const end = sectionEnd(lines, start);
    lines.splice(end, 0, ...(end === start + 1 ? ['', text] : [text]));
    return;
  }
  while (lines.length > 0 && lines.at(-1)!.trim() === '') lines.pop();
  lines.push('', heading, '', text, '');
}

function matchesUnder(lines: readonly string[], heading: string, before: string): number[] {
  let current = '';
  return lines.flatMap((line, index) => {
    if (isHeading(line)) current = line.trimEnd();
    const same = maskPrivateText(line.trimEnd()) === maskPrivateText(before.trimEnd());
    return current === heading.trimEnd() && same ? [index] : [];
  });
}

function editLines(lines: string[], edit: SpecEdit): void {
  if (edit.before === null) {
    addUnder(lines, edit.heading.trimEnd(), edit.after!);
    return;
  }
  const found = matchesUnder(lines, edit.heading, edit.before);
  if (found.length !== 1) {
    throw new Error(
      `The spec has this line ${found.length} times under "${edit.heading}", and it has to be there once: ${edit.before}`,
    );
  }
  lines.splice(found[0]!, 1, ...(edit.after === null ? [] : [edit.after]));
}

function edited(markdown: string, change: (lines: string[]) => void): string {
  const lines = markdown.split(/\r?\n/u);
  change(lines);
  return lines.join(markdown.includes('\r\n') ? '\r\n' : '\n');
}

export function applySpecEdits(markdown: string, edits: readonly SpecEdit[]): string {
  return edited(markdown, (lines) => edits.forEach((edit) => editLines(lines, edit)));
}

export function undoSpecEdits(markdown: string, edits: readonly SpecEdit[]): string {
  const back = edits.map(({ heading, before, after }) => ({
    heading,
    before: after,
    after: before,
  }));
  return applySpecEdits(markdown, back.reverse());
}

export function writeChoiceLine(
  markdown: string,
  answer: AnsweredChoice,
  replaces: { decision_id?: string; choice_id?: string | null } = {},
): string {
  return edited(markdown, (lines) => {
    if (lines.some((line) => decisionNamedBy(line) === answer.decision_id)) return;
    const old = lines.findIndex(
      (line) =>
        (replaces.decision_id !== undefined && decisionNamedBy(line) === replaces.decision_id) ||
        (replaces.choice_id && CHOICE_LINE.exec(line)?.[1] === replaces.choice_id),
    );
    if (old >= 0) {
      const id = CHOICE_LINE.exec(lines[old]!)![1]!;
      lines[old] = `- ${id}: ${answerChoiceText(answer)}`;
      return;
    }
    const ids = lines.flatMap((line) => CHOICE_LINE.exec(line)?.[1] ?? []);
    const next = Math.max(0, ...ids.map((id) => Number(id.slice(3)))) + 1;
    const text = `- CH-${next}: ${answerChoiceText(answer)}`;
    const none = lines.findIndex((line) => NO_CHOICES_LINE.test(line));
    const last = lines.map((line) => CHOICE_LINE.test(line)).lastIndexOf(true);
    if (none >= 0) lines[none] = text;
    else if (last >= 0) lines.splice(last + 1, 0, text);
    else addUnder(lines, CHOICES_HEADING, text);
  });
}
