import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';

import { PATHS } from '@/core/constants/paths.js';
import { renameWithRetrySync } from '@/core/fs/atomic-rename.js';
import { withFileLockSync } from '@/core/fs/file-lock.js';
import { toPosixPath } from '@/core/path-utils.js';
import type { SpecLineChange, SpecLineWriter } from '@/decisions/spec-line-writer.js';
import { mintDecisionId } from '@/decisions/authoring.js';
import { maskPrivateText } from '@/decisions/mask-private-text.js';
import { readFeatureSpecification } from '@/feature-evidence/artifacts.js';
import { featureChangeKey } from '@/feature-evidence/paths.js';
import { listFeatureDirs } from '@/feature-evidence/enumerate.js';
import { DecisionStore } from '@/planning/decision-store.js';
import { stagedFilePath } from '@/spec-pipeline/run-store.js';
import {
  extractRequirementIds,
  requirementKind,
  type TraceArtifact,
} from '@/spec-pipeline/trace.js';

import { answeredChoice, writesSpecLines } from './choice-answers.js';
import {
  applySpecEdits,
  undoSpecEdits,
  writeChoiceLine,
  type AnsweredChoice,
} from './answer-text.js';
import { decisionFact, foundState } from './choice-facts.js';
import {
  lineKey,
  readChoiceRecord,
  specLines,
  writeChoiceRecord,
  type ChoiceRecord,
  type FoundChoice,
} from './choice-record.js';
import { openFoundDecision } from './choice-search.js';
import { buildSpecChangePacket } from './spec-decisions.js';

const JOURNAL_DIR = '.paqad/tmp/answer-lines';

interface FileChange {
  path: string;
  before: string;
  after: string;
}

interface Journal {
  decision_id: string;
  files: FileChange[];
  dir_name?: string;
  reopens?: boolean;
}

function writeWhole(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, text);
  renameWithRetrySync(temporary, path);
}

const journalPath = (projectRoot: string, id: string): string =>
  join(projectRoot, JOURNAL_DIR, `${id}.json`);

function readJournal(projectRoot: string, path: string): Journal {
  try {
    const journal = JSON.parse(readFileSync(path, 'utf8')) as Journal | null;
    if (Array.isArray(journal?.files)) return journal;
  } catch {}
  const file = toPosixPath(relative(projectRoot, path));
  throw new Error(
    `${file} cannot be read. It holds the spec lines of an answer that was stopped halfway. Delete this file, check that the spec says what the answer to ${basename(path, '.json')} chose, then run the command again.`,
  );
}

function settleJournal(projectRoot: string, path: string): void {
  const journal = readJournal(projectRoot, path);
  const name = `${journal.decision_id}.json`;
  const saved = existsSync(join(projectRoot, PATHS.DECISIONS_RESOLVED_DIR, name));
  for (const file of journal.files) {
    writeWhole(join(projectRoot, file.path), saved ? file.after : file.before);
  }
  const pending = join(projectRoot, PATHS.DECISIONS_PENDING_DIR, name);
  if (saved && existsSync(pending)) unlinkSync(pending);
  if (saved && journal.dir_name !== undefined) {
    const { decision_id: id, dir_name: dirName, reopens } = journal;
    askFound(
      projectRoot,
      dirName,
      (choice) => choice.waits_for === id || (reopens === true && choice.settled === true),
    );
  }
  rmSync(path);
}

export function withSpecLock<T>(projectRoot: string, action: () => T): T {
  const dir = join(projectRoot, JOURNAL_DIR);
  mkdirSync(dir, { recursive: true });
  return withFileLockSync(join(dir, '.lock'), action);
}

function journalPaths(projectRoot: string): string[] {
  const dir = join(projectRoot, JOURNAL_DIR);
  return existsSync(dir)
    ? readdirSync(dir)
        .filter((name) => name.endsWith('.json'))
        .map((name) => join(dir, name))
    : [];
}

export function recoverAnswers(projectRoot: string): void {
  const isReleased = ({ waits_for: id }: FoundChoice): boolean => {
    const state = id === null ? undefined : decisionFact(projectRoot, id)?.state;
    return state === 'answered' || state === 'overruled';
  };
  const waiting = (): string[] =>
    listFeatureDirs(projectRoot).filter(
      (dirName) =>
        readChoiceRecord(projectRoot, dirName)?.found.some(isReleased) &&
        !readFeatureSpecification(projectRoot, dirName)?.frozen,
    );
  if (journalPaths(projectRoot).length === 0 && waiting().length === 0) return;
  withSpecLock(projectRoot, () => {
    for (const path of journalPaths(projectRoot)) settleJournal(projectRoot, path);
    for (const dirName of waiting()) askFound(projectRoot, dirName, isReleased);
  });
}

function specAfter(markdown: string, change: SpecLineChange, record: ChoiceRecord | null): string {
  const answer = answeredChoice(change.packet, change.chosen);
  if (!change.overrules)
    return writeChoiceLine(applySpecEdits(markdown, answer.spec_edits ?? []), answer, {
      choice_id: record?.found.find((entry) => entry.decision_id === answer.decision_id)?.asked
        ?.choice_id,
    });
  const old = answeredChoice(change.overrules.packet, change.overrules.chosen);
  const undone = undoSpecEdits(markdown, old.spec_edits ?? []);
  return writeChoiceLine(applySpecEdits(undone, answer.spec_edits ?? []), answer, {
    decision_id: old.decision_id,
  });
}

function traceAfter(raw: string, before: string, after: string, id: string): string {
  const trace = JSON.parse(raw) as TraceArtifact;
  const was = new Set(extractRequirementIds(before));
  const now = new Set(extractRequirementIds(after));
  const entries = trace.entries.filter((entry) => now.has(entry.id) || !was.has(entry.id));
  const traced = new Set(entries.map((entry) => entry.id));
  for (const requirement of now) {
    const kind = requirementKind(requirement);
    if (kind === null || traced.has(requirement) || was.has(requirement)) continue;
    entries.push({ id: requirement, kind, source: id });
  }
  return `${JSON.stringify({ ...trace, entries }, null, 2)}\n`;
}

function fileChanges(projectRoot: string, dirName: string, change: SpecLineChange): FileChange[] {
  const record = readChoiceRecord(projectRoot, dirName);
  const craft = stagedFilePath(dirName, 'craft');
  const specs = [...new Set([record?.spec_file, craft])].filter(
    (path): path is string => path !== undefined && existsSync(join(projectRoot, path)),
  );
  if (specs.length === 0 || (record !== null && specs[0] !== record.spec_file)) {
    throw new Error(
      `The spec of this change is not where the search read it${record ? ` (${record.spec_file})` : ''}, so ${change.packet.id} stays open.`,
    );
  }
  const files = specs.map((path) => {
    const before = readFileSync(join(projectRoot, path), 'utf8');
    return { path, before, after: specAfter(before, change, record) };
  });
  const trace = stagedFilePath(dirName, 'trace');
  if (existsSync(join(projectRoot, trace))) {
    const before = readFileSync(join(projectRoot, trace), 'utf8');
    const { before: specBefore, after: specNow } = files[0]!;
    files.push({
      path: trace,
      before,
      after: traceAfter(before, specBefore, specNow, change.packet.id),
    });
  }
  return files;
}

function askSpecChange(projectRoot: string, dirName: string, answer: AnsweredChoice): void {
  const spec = readFeatureSpecification(projectRoot, dirName)!;
  const store = new DecisionStore(projectRoot);
  store.initialize();
  store.writePending(
    buildSpecChangePacket({
      decision_id: mintDecisionId(),
      spec_id: spec.spec_id,
      spec_file: spec.spec_file,
      detail: `${answer.decision_id} now says: ${maskPrivateText(answer.label)}. The frozen spec still follows the overruled answer.`,
      task_session_id: featureChangeKey(dirName),
      created_at: new Date().toISOString(),
    }),
  );
}

function askFound(
  projectRoot: string,
  dirName: string,
  isDue: (choice: FoundChoice) => boolean,
): string[] {
  const record = readChoiceRecord(projectRoot, dirName);
  if (!record?.found.some(isDue) || !existsSync(join(projectRoot, record.spec_file))) return [];
  const markdown = readFileSync(join(projectRoot, record.spec_file), 'utf8');
  const lines = new Set(specLines(markdown).map(lineKey));
  const separate = record.runs.at(-1)!.separate;
  const asked = new Map<string, string>();
  const found = record.found.map((choice) => {
    if (!isDue(choice)) return choice;
    const open: FoundChoice = { ...choice, decision_id: null, waits_for: null };
    delete open.settled;
    const line = lineKey({ heading: choice.heading, text: choice.line });
    if (lines.has(line) === (choice.asked?.removed ?? false))
      return { ...open, settled: true as const };
    const first = asked.get(line);
    if (first !== undefined) return { ...open, waits_for: first };
    const id = openFoundDecision(projectRoot, dirName, open, { markdown, separate });
    asked.set(line, id);
    return { ...open, decision_id: id };
  });
  writeChoiceRecord(projectRoot, dirName, { ...record, found });
  return [...asked.values()];
}

export function askLostChoices(projectRoot: string, dirName: string): string[] {
  return askFound(projectRoot, dirName, (choice) => foundState(projectRoot, choice) === 'lost');
}

export function specLineWriter(projectRoot: string): SpecLineWriter {
  return (change, save) => {
    recoverAnswers(projectRoot);
    const answer = answeredChoice(change.packet, change.chosen);
    const old = change.overrules
      ? answeredChoice(change.overrules.packet, change.overrules.chosen)
      : null;
    if (!writesSpecLines(answer) && (old === null || !writesSpecLines(old))) return save();
    const dirName = listFeatureDirs(projectRoot).find(
      (name) => featureChangeKey(name) === change.packet.change,
    );
    if (dirName === undefined) {
      throw new Error(`${answer.decision_id} writes spec lines, but it belongs to no open change.`);
    }
    if (readFeatureSpecification(projectRoot, dirName)?.frozen) {
      const saved = save();
      askSpecChange(projectRoot, dirName, answer);
      return saved;
    }
    return withSpecLock(projectRoot, () => {
      const files = fileChanges(projectRoot, dirName, change);
      const journal = journalPath(projectRoot, answer.decision_id);
      writeWhole(
        journal,
        JSON.stringify({
          decision_id: answer.decision_id,
          files,
          dir_name: dirName,
          reopens: change.overrules !== undefined,
        } satisfies Journal),
      );
      try {
        for (const file of files) writeWhole(join(projectRoot, file.path), file.after);
        return save();
      } finally {
        settleJournal(projectRoot, journal);
      }
    });
  };
}
