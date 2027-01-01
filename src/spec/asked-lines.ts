import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { CHOICE_LINE, isChoiceLine } from '@/core/text/choice-line.js';
import { SPEC_EDITS_FORMAT } from '@/decisions/spec-edits.js';
import { readFeatureSpecification } from '@/feature-evidence/artifacts.js';
import { readRequest } from '@/spec-pipeline/run-store.js';

import { answeredChoices } from './choice-answers.js';
import { decisionNamedBy } from './answer-text.js';
import { requestHolds } from './choice-blockers.js';
import { foundState } from './choice-facts.js';
import {
  ASK_COMMAND,
  lineKey,
  readChoiceRecord,
  requestHash,
  searchesUsedUp,
  specLines,
  writeChoiceRecord,
  type ChoiceRecord,
  type FoundChoice,
  type SearchLine,
} from './choice-record.js';
import {
  foundOptions,
  lineQuotes,
  maskedKey,
  openFoundDecision,
  sharedText,
  specState,
  type SpecState,
} from './choice-search.js';
import { extractChoices } from './spec-choices.js';

const QUESTION_FILE = '.paqad/tmp/high-table/question.json';

interface AskedSpec {
  record: ChoiceRecord;
  markdown: string;
  state: SpecState;
}

function readAskedSpec(projectRoot: string, dirName: string): AskedSpec {
  const record = readChoiceRecord(projectRoot, dirName);
  if (record === null) {
    throw new Error(
      'The spec was not searched yet. Run the search first, or open the question with paqad-ai decision create.',
    );
  }
  if (readFeatureSpecification(projectRoot, dirName)?.frozen) {
    throw new Error('The spec is frozen, so its lines are not asked here.');
  }
  if (record.request_hash !== requestHash(readRequest(projectRoot, dirName))) {
    throw new Error('The saved request changed, so the whole spec is searched again first.');
  }
  const markdown = readFileSync(join(projectRoot, record.spec_file), 'utf8');
  const { answers, overruled } = answeredChoices(projectRoot, dirName);
  const state = specState(markdown, record, answers, overruled);
  if (state.unread.length + state.removed.length > 0 && !searchesUsedUp(record)) {
    throw new Error(
      'The spec changed after the search, and a search is left for it, so search it first: paqad-ai spec choices brief.',
    );
  }
  return { record, markdown, state };
}

export function askForm(projectRoot: string, dirName: string) {
  const { markdown, state } = readAskedSpec(projectRoot, dirName);
  return {
    changed_lines: state.unread,
    removed_lines: state.removed,
    choices: extractChoices(markdown).listed,
    file_format: {
      choice_id: '<the CH- number this question settles, or leave it out>',
      spec_words: '<one changed or removed line, letter for letter, or leave it out>',
      question: '<the open choice as a plain question>',
      options: [
        { label: '<what the spec does now>', now: true },
        { label: '<another way>', description: '<one sentence>', spec_edits: SPEC_EDITS_FORMAT },
      ],
    },
    how: [
      'Ask one choice in one file. Give choice_id for a CH- line, spec_words for a changed line, or both.',
      'Exactly one option has "now": true and is what the spec does today. Every other option gives its spec_edits.',
      'When the changed line stands in place of an older one, give the older line back in another option. One answer then settles both lines.',
      'Put no names, addresses, keys or words of the request into a question or an option.',
      `Write ${QUESTION_FILE}, then run: ${ASK_COMMAND} ${QUESTION_FILE}`,
    ],
  };
}

interface Subject {
  line: SearchLine;
  choice_id: string | null;
  removed: boolean;
}

function changedLine(words: string, { unread, removed }: SpecState): Subject {
  const changed = [
    ...unread.map((line) => ({ line, removed: false })),
    ...removed.map((line) => ({ line, removed: true })),
  ];
  const match =
    changed.find(({ line }) => line.text.trim() === words.trim()) ??
    changed.find(({ line }) => words.trim() !== '' && requestHolds(line.text, words));
  if (match === undefined) {
    throw new Error(
      `spec_words must be words of a changed line, letter for letter: ${lineQuotes(changed.map(({ line }) => line)) || 'no line changed'}.`,
    );
  }
  const id = match.removed ? undefined : CHOICE_LINE.exec(match.line.text)?.[1];
  return { ...match, choice_id: id ?? null };
}

function choiceLine(id: string, markdown: string): SearchLine {
  const lines = specLines(markdown).filter((line) => CHOICE_LINE.exec(line.text)?.[1] === id);
  if (lines.length === 1) return lines[0]!;
  throw new Error(
    lines.length === 0
      ? `choice_id: ${id} is not in the spec.`
      : `choice_id: ${id} is used for two choices. Give each choice its own number first.`,
  );
}

function subjectOf(raw: Record<string, unknown>, { markdown, state }: AskedSpec): Subject {
  const { choice_id: id, spec_words: words } = raw;
  const named = typeof id === 'string' ? choiceLine(id, markdown) : null;
  if (typeof words !== 'string') {
    if (named === null) throw new Error('Give spec_words, choice_id or both.');
    return { line: named, choice_id: id as string, removed: false };
  }
  const subject = changedLine(words, state);
  if (named === null) {
    if (subject.choice_id !== null) choiceLine(subject.choice_id, markdown);
    return subject;
  }
  return { ...subject, choice_id: id as string };
}

function replacedDecision({ line, choice_id: id }: Subject, markdown: string): string | null {
  return decisionNamedBy(id === null ? line.text : choiceLine(id, markdown).text);
}

export function askChoice(projectRoot: string, dirName: string, raw: unknown): { asked: string } {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error('The question must be one object.');
  }
  const item = raw as Record<string, unknown>;
  const spec = readAskedSpec(projectRoot, dirName);
  const { record, markdown, state } = spec;
  const subject = subjectOf(item, spec);
  const { line, choice_id, removed } = subject;
  const open = record.found.find(
    (found) =>
      foundState(projectRoot, found) === 'open' &&
      (lineKey({ heading: found.heading, text: found.line }) === lineKey(line) ||
        (choice_id !== null && found.asked?.choice_id === choice_id)),
  );
  if (open) throw new Error(`${open.decision_id} already asks about this line. Answer it first.`);
  const options = foundOptions('question', item.options, markdown);
  const edits = options.flatMap((option) => option.spec_edits);
  const linesOf = (side: 'before' | 'after') =>
    new Set([
      maskedKey(line),
      ...edits.flatMap(({ heading, [side]: text }) =>
        text === null ? [] : [maskedKey({ heading, text })],
      ),
    ]);
  const before = linesOf('before');
  const after = linesOf('after');
  const found: FoundChoice = {
    heading: line.heading,
    line: line.text,
    question: sharedText('question', item.question, markdown),
    options,
    decision_id: null,
    waits_for: null,
    asked: {
      choice_id,
      replaces: replacedDecision(subject, markdown),
      removed,
      kept: state.unread.filter(
        (entry) => !isChoiceLine(entry.text) && before.has(maskedKey(entry)),
      ),
      gone: state.removed.filter((entry) => after.has(maskedKey(entry))),
    },
  };
  const separate = record.runs.at(-1)!.separate;
  const asked = openFoundDecision(projectRoot, dirName, found, separate);
  writeChoiceRecord(projectRoot, dirName, {
    ...record,
    found: [...record.found, { ...found, decision_id: asked }],
  });
  return { asked };
}
