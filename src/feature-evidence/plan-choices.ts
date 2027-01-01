import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { PATHS } from '@/core/constants/paths.js';
import { withoutRequestSource } from '@/core/text/choice-line.js';
import { slugifyAscii } from '@/core/text/trim-char.js';
import { isContractDecisionId } from '@/decisions/authoring.js';
import { shellArg } from '@/decisions/earlier-answers.js';
import { replaceHidden } from '@/decisions/scoring/evidence.js';
import { parseChoiceSource } from '@/spec/spec-choices.js';

import type { PlanChoice } from './types.js';

const DEFAULT_OPTIONS = ['Do what the plan says', 'Do something else'];

interface AskedChoice {
  question: string;
  options: string[];
}

function plainText(value: unknown): string {
  return typeof value === 'string' ? replaceHidden(value, ' ').replace(/\s+/gu, ' ').trim() : '';
}

function optionText(option: unknown): string {
  return plainText(
    typeof option === 'object' && option !== null ? (option as { label?: unknown }).label : option,
  );
}

function askedChoice(entry: unknown): AskedChoice {
  const fields =
    typeof entry === 'object' && entry !== null
      ? (entry as { question?: unknown; options?: unknown })
      : { question: entry };
  const options = (Array.isArray(fields.options) ? fields.options : [])
    .map(optionText)
    .filter((option) => option !== '');
  return {
    question:
      withoutRequestSource(plainText(fields.question)) ||
      'Which way should this part of the plan go?',
    options: options.length < 2 ? DEFAULT_OPTIONS : options,
  };
}

export function createDecisionCommand(entry: unknown): string {
  const { question, options } = askedChoice(entry);
  return [
    'paqad-ai decision create --category intake.requirement',
    `--title=${shellArg(question)}`,
    `--context=${shellArg('The plan lists this choice with no decision yet.')}`,
    ...options.map(
      (label, index) =>
        `--option=${shellArg(`${slugifyAscii(label) || `option-${index + 1}`}=${label}`)}`,
    ),
  ].join(' ');
}

export function isKnownDecision(projectRoot: string, id: unknown): id is string {
  return (
    typeof id === 'string' &&
    isContractDecisionId(id) &&
    [PATHS.DECISIONS_PENDING_DIR, PATHS.DECISIONS_RESOLVED_DIR].some((dir) =>
      existsSync(join(projectRoot, dir, `${id}.json`)),
    )
  );
}

export const planDecisionLine = (entry: unknown): string =>
  typeof entry === 'string' && isContractDecisionId(entry)
    ? entry
    : `Not recorded as a decision: ${plainText(entry)}`;

export function planChoiceErrors(choices: unknown, decisions: readonly unknown[]): string[] {
  if (choices === undefined) return [];
  if (!Array.isArray(choices)) return ['"choices" must be a list of { "choice", "source" }.'];
  return (choices as Partial<PlanChoice>[]).flatMap((entry) => {
    const text = plainText(entry?.choice);
    const source = parseChoiceSource(typeof entry?.source === 'string' ? entry.source : '');
    if (text !== '' && source !== null) {
      return source.kind !== 'decision' || decisions.includes(source.decision_id)
        ? []
        : [
            `The choice "${text}" names ${source.decision_id}, but "decisions" does not list it. Add the id there, or run: ${createDecisionCommand(text)}`,
          ];
    }
    return [
      `The choice "${text}" has no source: a decision id, request, "<exact words>" or a rule id. Run: ${createDecisionCommand(text)}`,
    ];
  });
}

export function planDecisionErrors(projectRoot: string, decisions: unknown): string[] {
  if (decisions === undefined) return [];
  if (!Array.isArray(decisions)) return ['"decisions" must be a list of decision ids.'];
  return decisions
    .filter((entry) => !isKnownDecision(projectRoot, entry))
    .map((entry) => {
      const { question } = askedChoice(entry);
      return isContractDecisionId(question)
        ? `"decisions" names ${question}, but there is no such decision. Create it, or take the id out: ${createDecisionCommand(null)}`
        : `"decisions" holds "${question}", which is not a decision id. Run: ${createDecisionCommand(entry)}`;
    });
}
