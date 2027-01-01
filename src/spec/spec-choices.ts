import { splitLines } from '@/compliance/markdown.js';
import type { ChoiceSource, SpecChoice, SpecChoices } from '@/core/types/feature-spec.js';

const CHOICE_LINE = /^\s*(?:[-*+]\s+)?(?:\*\*)?(CH-\d+)(?:\*\*)?\s*[:.)-]?\s*(.*)$/u;
const NO_CHOICES_LINE = /^\s*(?:[-*+]\s+)?(?:\*\*)?No choices:(?:\*\*)?\s*(.*\S)\s*$/iu;
const SOURCE_MARK = /(?:^|\s)Source:\s*(?=D-|RL-|request\b)/u;

const DECISION_SOURCE = /^(D-[0-9A-Z]{26})(?:,\s*([^\s,]+?))?\.?$/u;
const REQUEST_SOURCE = /^request,\s*["“](.*\S.*)["”]\.?$/u;
const RULE_SOURCE = /^(RL-[0-9a-f]{4,})\.?$/iu;

export const CHOICE_LINE_FORMS: readonly string[] = [
  'CH-1: <the choice>. Source: D-<id>, <option key>.',
  'CH-1: <the choice>. Source: request, "<the exact words of the request>".',
  'CH-1: <the choice>. Source: RL-<rule id>.',
];

export const NO_CHOICES_FORM = 'No choices: <one sentence that says why there was none>';

export function parseChoiceSource(value: string): ChoiceSource | null {
  const text = value.trim();
  const decision = DECISION_SOURCE.exec(text);
  if (decision) {
    return { kind: 'decision', decision_id: decision[1]!, option_key: decision[2] ?? null };
  }
  const request = REQUEST_SOURCE.exec(text);
  if (request) return { kind: 'request', quote: request[1]!.trim() };
  const rule = RULE_SOURCE.exec(text);
  return rule ? { kind: 'rule', rule_id: rule[1]!.replace(/^rl/iu, 'RL') } : null;
}

function parseChoice(id: string, rest: string): SpecChoice {
  const mark = SOURCE_MARK.exec(rest);
  return mark
    ? {
        choice_id: id,
        text: rest.slice(0, mark.index).trim(),
        source: parseChoiceSource(rest.slice(mark.index + mark[0].length)),
      }
    : { choice_id: id, text: rest.trim(), source: null };
}

export function isChoiceLine(line: string): boolean {
  return CHOICE_LINE.test(line) || NO_CHOICES_LINE.test(line);
}

export function extractChoices(markdown: string): SpecChoices {
  const listed: SpecChoice[] = [];
  let none: string | null = null;
  for (const line of splitLines(markdown)) {
    const choice = CHOICE_LINE.exec(line);
    if (choice) listed.push(parseChoice(choice[1]!, choice[2]!));
    none ??= NO_CHOICES_LINE.exec(line)?.[1] ?? null;
  }
  return { listed, none };
}
