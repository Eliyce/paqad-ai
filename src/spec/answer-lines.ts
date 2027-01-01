import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';

import { PATHS } from '@/core/constants/paths.js';
import { withFileLockSync } from '@/core/fs/file-lock.js';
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
import { foundState } from './choice-facts.js';
import {
  lineKey,
  readChoiceRecord,
  specLines,
  writeChoiceRecord,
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
}

function writeWhole(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, text);
  renameSync(temporary, path);
}

const journalPath = (projectRoot: string, id: string): string =>
  join(projectRoot, JOURNAL_DIR, `${id}.json`);

function settleJournal(projectRoot: string, path: string): void {
  const journal = JSON.parse(readFileSync(path, 'utf8')) as Journal;
  const name = `${journal.decision_id}.json`;
  const saved = existsSync(join(projectRoot, PATHS.DECISIONS_RESOLVED_DIR, name));
  for (const file of journal.files) {
    writeWhole(join(projectRoot, file.path), saved ? file.after : file.before);
  }
  const pending = join(projectRoot, PATHS.DECISIONS_PENDING_DIR, name);
  if (saved && existsSync(pending)) unlinkSync(pending);
  rmSync(path);
}

function withSpecLock<T>(projectRoot: string, action: () => T): T {
  const dir = join(projectRoot, JOURNAL_DIR);
  mkdirSync(dir, { recursive: true });
  return withFileLockSync(join(dir, '.lock'), action);
}

export function recoverAnswers(projectRoot: string): void {
  const dir = join(projectRoot, JOURNAL_DIR);
  if (!existsSync(dir)) return;
  withSpecLock(projectRoot, () => {
    for (const name of readdirSync(dir).filter((entry) => entry.endsWith('.json'))) {
      settleJournal(projectRoot, join(dir, name));
    }
  });
}

function specAfter(markdown: string, change: SpecLineChange): string {
  const answer = answeredChoice(change.packet, change.chosen);
  if (!change.overrules)
    return writeChoiceLine(applySpecEdits(markdown, answer.spec_edits ?? []), answer);
  const old = answeredChoice(change.overrules.packet, change.overrules.chosen);
  const undone = undoSpecEdits(markdown, old.spec_edits ?? []);
  return writeChoiceLine(applySpecEdits(undone, answer.spec_edits ?? []), answer, old.decision_id);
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
    return { path, before, after: specAfter(before, change) };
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
  if (!record?.found.some(isDue)) return [];
  const lines = new Set(
    specLines(readFileSync(join(projectRoot, record.spec_file), 'utf8')).map(lineKey),
  );
  const separate = record.runs.at(-1)!.separate;
  const asked = new Map<string, string>();
  const found = record.found.map((choice) => {
    if (!isDue(choice)) return choice;
    const open: FoundChoice = { ...choice, decision_id: null, waits_for: null };
    delete open.settled;
    const line = lineKey({ heading: choice.heading, text: choice.line });
    if (!lines.has(line)) return { ...open, settled: true as const };
    const first = asked.get(line);
    if (first !== undefined) return { ...open, waits_for: first };
    const id = openFoundDecision(projectRoot, dirName, open, separate);
    asked.set(line, id);
    return { ...open, decision_id: id };
  });
  writeChoiceRecord(projectRoot, dirName, { ...record, found });
  return [...asked.values()];
}

export function askLostChoices(projectRoot: string, dirName: string): string[] {
  const found = readChoiceRecord(projectRoot, dirName)?.found ?? [];
  const isLost = (choice: FoundChoice) => foundState(projectRoot, choice) === 'lost';
  const lost = new Set(found.filter(isLost).map((choice) => choice.decision_id));
  return askFound(
    projectRoot,
    dirName,
    (choice) => isLost(choice) || (choice.waits_for !== null && lost.has(choice.waits_for)),
  );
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
    const saved = withSpecLock(projectRoot, () => {
      const files = fileChanges(projectRoot, dirName, change);
      const journal = journalPath(projectRoot, answer.decision_id);
      writeWhole(journal, JSON.stringify({ decision_id: answer.decision_id, files }));
      try {
        for (const file of files) writeWhole(join(projectRoot, file.path), file.after);
        return save();
      } finally {
        settleJournal(projectRoot, journal);
      }
    });
    askFound(
      projectRoot,
      dirName,
      (choice) =>
        choice.waits_for === answer.decision_id ||
        (change.overrules !== undefined && choice.settled === true),
    );
    return saved;
  };
}
