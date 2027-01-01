import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { sha256Hex, splitLines } from '@/compliance/markdown.js';
import { renameWithRetrySync } from '@/core/fs/atomic-rename.js';
import type { SpecEdit } from '@/planning/decision-packet.js';
import { documentSessionId, stampFeatureDocument } from '@/feature-evidence/bundle-document.js';
import { ENVELOPE_HEADER_KEYS, splitFrontMatter } from '@/feature-evidence/envelope.js';
import { featureFilePath } from '@/feature-evidence/paths.js';
import { CHOICES_DOC_TYPE, FEATURE_DOC_SCHEMA_VERSION } from '@/feature-evidence/types.js';

export const MAX_FOLLOW_UPS = 2;

export type QuoteVerdict = 'yes' | 'no' | 'unsure';
export type DecisionVerdict = 'same' | 'differs' | 'unsure';

export interface SearchLine {
  heading: string;
  text: string;
}

export interface SearchRun {
  kind: 'full' | 'follow-up';
  at: string;
  agent_id: string | null;
  separate: boolean;
  writer_known: boolean;
}

export interface FoundOption {
  option_key: string;
  label: string;
  one_line_preview?: string;
  spec_edits: SpecEdit[];
}

export interface AskedLines {
  choice_id: string | null;
  choice_line: string | null;
  replaces: string | null;
  removed: boolean;
  kept: SearchLine[];
  gone: SearchLine[];
}

export interface FoundChoice {
  heading: string;
  line: string;
  question: string;
  options: FoundOption[];
  decision_id: string | null;
  waits_for: string | null;
  settled?: true;
  asked?: AskedLines;
}

export interface ChoiceRecord {
  spec_file: string;
  request_hash: string;
  runs: SearchRun[];
  read_at?: string;
  lines: SearchLine[];
  added: SearchLine[];
  found: FoundChoice[];
  quotes: Record<string, { quote: string; verdict: QuoteVerdict; spec_words: string }>;
  decisions: Record<string, { verdict: DecisionVerdict; spec_words: string }>;
  read_as_settled: { text: string; why: string }[];
}

export const ASK_COMMAND = 'paqad-ai spec choices ask';

export const followUpsUsed = (record: ChoiceRecord): number =>
  record.runs.filter((run) => run.kind === 'follow-up').length;

export const searchesUsedUp = (record: ChoiceRecord): boolean =>
  followUpsUsed(record) >= MAX_FOLLOW_UPS;

export const askChoiceStep = (choiceId: string): string =>
  `Ask it as a question: run ${ASK_COMMAND}, which prints what to write, and give "choice_id": "${choiceId}". The answer becomes its source with no new search.`;

export function requestHash(request: string): string {
  return sha256Hex(request.replace(/\s+/gu, ' ').trim());
}

export function specLines(markdown: string): SearchLine[] {
  const lines: SearchLine[] = [];
  let heading = '';
  for (const raw of splitLines(splitFrontMatter(markdown).body)) {
    const text = raw.trimEnd();
    if (/^#{1,6} \S/u.test(text)) heading = text;
    if (text.trim() !== '') lines.push({ heading, text });
  }
  return lines;
}

export function lineKey(line: SearchLine): string {
  return `${line.heading}\n${line.text}`;
}

export function linesNotIn(lines: readonly SearchLine[], other: readonly SearchLine[]) {
  const known = new Set(other.map(lineKey));
  return lines.filter((line) => !known.has(lineKey(line)));
}

export function readChoiceRecord(projectRoot: string, dirName: string): ChoiceRecord | null {
  let parsed: Record<string, unknown> | null;
  try {
    const raw = readFileSync(join(projectRoot, featureFilePath(dirName, 'choices')), 'utf8');
    parsed = JSON.parse(raw) as Record<string, unknown> | null;
  } catch {
    return null;
  }
  if (!Array.isArray(parsed?.found)) return null;
  for (const key of ENVELOPE_HEADER_KEYS) delete parsed[key];
  return parsed as unknown as ChoiceRecord;
}

export function writeChoiceRecord(
  projectRoot: string,
  dirName: string,
  record: ChoiceRecord,
): string {
  const rel = featureFilePath(dirName, 'choices');
  const path = join(projectRoot, rel);
  const doc = stampFeatureDocument({
    projectRoot,
    dirName,
    docType: CHOICES_DOC_TYPE,
    schemaVersion: FEATURE_DOC_SCHEMA_VERSION,
    sessionId: documentSessionId(projectRoot, dirName),
    body: { ...record },
  });
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(doc, null, 2)}\n`);
  renameWithRetrySync(temporary, path);
  return rel;
}
