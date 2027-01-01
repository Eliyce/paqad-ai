import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { SpecChoice, SpecChoices } from '@/core/types/feature-spec.js';
import { isContractDecisionId } from '@/decisions/authoring.js';
import { featureFilePath } from '@/feature-evidence/paths.js';
import { createDecisionCommand, isKnownDecision } from '@/feature-evidence/plan-choices.js';
import { foundState } from '@/spec/choice-facts.js';
import { readChoiceRecord, type FoundChoice } from '@/spec/choice-record.js';
import { ASK_AGAIN_COMMAND } from '@/spec/search-blockers.js';

export interface HudNotRecordedChoice {
  key: string;
  text: string;
  place: string;
  next: string | null;
}

export interface HudChoiceRows {
  not_recorded: HudNotRecordedChoice[];
  named: ReadonlySet<string>;
  no_choices: boolean;
}

interface SpecDocument {
  frozen?: unknown;
  choices?: Partial<SpecChoices>;
}

const oneLine = (value: string): string => value.replace(/\s+/gu, ' ').trim();

function readPlanDecisions(projectRoot: string, dirName: string): unknown[] {
  const path = join(projectRoot, featureFilePath(dirName, 'plan'));
  if (!existsSync(path)) return [];
  try {
    const plan = JSON.parse(readFileSync(path, 'utf8')) as { decisions?: unknown };
    return Array.isArray(plan.decisions) ? plan.decisions : [];
  } catch {
    return [];
  }
}

function planText(entry: unknown): string {
  if (typeof entry === 'string') {
    return isContractDecisionId(entry) ? `${entry}: there is no such decision` : oneLine(entry);
  }
  const question = (entry as { question?: unknown } | null)?.question;
  return typeof question === 'string' ? oneLine(question) : 'A choice with no words';
}

function planRow(entry: unknown, index: number): HudNotRecordedChoice {
  const command = createDecisionCommand(
    typeof entry === 'string' && isContractDecisionId(entry) ? null : entry,
  );
  return {
    key: `plan-${index + 1}`,
    text: planText(entry),
    place: 'The plan',
    next: `Record it as a decision and put the id in the plan: ${command}`,
  };
}

function foundRow(projectRoot: string, found: FoundChoice, index: number): HudNotRecordedChoice {
  const heading = oneLine(found.heading.replace(/^#+/u, ''));
  return {
    key: `search-${index + 1}`,
    text: oneLine(found.question),
    place: heading === '' ? 'The spec' : `The spec, under "${heading}"`,
    next:
      foundState(projectRoot, found) !== 'waiting'
        ? `Its question is missing. To ask it again, run: ${ASK_AGAIN_COMMAND}`
        : `It waits for ${found.waits_for}, which is about the same spec line. After that answer it is asked or closed.`,
  };
}

function specRows(
  projectRoot: string,
  listed: readonly SpecChoice[],
  shown: ReadonlySet<unknown>,
): HudNotRecordedChoice[] {
  return listed.flatMap(({ choice_id: id, text, source }) => {
    const lost =
      source === null ||
      (source.kind === 'decision' &&
        !shown.has(source.decision_id) &&
        !isKnownDecision(projectRoot, source.decision_id));
    return lost
      ? [
          {
            key: `spec-${id}`,
            text: oneLine(text),
            place: 'The spec',
            next: `Record it as a decision and name it in the spec: ${createDecisionCommand(text)}`,
          },
        ]
      : [];
  });
}

function namedDecisions(entries: readonly unknown[], spec: SpecDocument | null): Set<string> {
  const listed = spec?.choices?.listed ?? [];
  return new Set([
    ...entries.filter((entry): entry is string => typeof entry === 'string'),
    ...listed.flatMap(({ source }) => (source?.kind === 'decision' ? [source.decision_id] : [])),
  ]);
}

export function buildChoiceRows(
  projectRoot: string,
  dirName: string,
  specification: unknown,
): HudChoiceRows {
  const spec = (specification ?? null) as SpecDocument | null;
  const entries = readPlanDecisions(projectRoot, dirName);
  const found = readChoiceRecord(projectRoot, dirName)?.found ?? [];
  const rows = [
    ...entries.flatMap((entry, index) =>
      isKnownDecision(projectRoot, entry) ? [] : [planRow(entry, index)],
    ),
    ...found.flatMap((choice, index) =>
      choice.settled || isKnownDecision(projectRoot, choice.decision_id)
        ? []
        : [foundRow(projectRoot, choice, index)],
    ),
    ...specRows(
      projectRoot,
      spec?.choices?.listed ?? [],
      new Set([...entries, ...found.map((choice) => choice.decision_id)]),
    ),
  ];
  const frozen = Boolean(spec?.frozen);
  return {
    not_recorded: rows.map((row) => (frozen ? { ...row, next: null } : row)),
    named: namedDecisions(entries, spec),
    no_choices: typeof spec?.choices?.none === 'string',
  };
}
