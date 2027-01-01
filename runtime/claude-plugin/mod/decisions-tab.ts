import { countWords, decisionCounts } from './decision-counts';
import { DECISION_LENSES } from './decision-lenses';
import { slash } from './command-name';
import { brand } from './shell';
import type { TableLine } from './table';
import type {
  PaqadDecidedRow,
  PaqadHudSnapshot,
  PaqadNotRecordedChoice,
  PaqadPendingDecision,
  PaqadRatingDecision,
} from './types';

export const DECISIONS_EMPTY = 'No choices recorded for this change yet.';
export const NO_CHOICE_MADE = 'The spec says no choice was made.';
export const DECIDED_LIMIT = 10;
export const NOT_MATCHING = 'Score does not match its answers';
export const CANNOT_READ = 'Cannot be read';
export const NO_REASON = 'No reason recorded';
export const NO_SCORES = 'Not rated. This decision has no scores.';
export const NOT_RATED_YET = 'Not rated yet.';
export const EARLY_WORDS = 'early answer, person not proven';
export const WAITING_WORD = 'Waiting';
export const NOT_RECORDED_WORD = 'Not recorded';
export const RECOMMENDED_WORD = 'Recommended';
export const NOTHING_NEEDED = 'Nothing is needed from you.';
export const MAX_RETRIES = 3;
export const STAR_BAR = 4;
export const DECISIONS_DIRS = {
  pending: '.paqad/decisions/pending',
  resolved: '.paqad/decisions/resolved',
};

export function decidedWords(who: PaqadDecidedRow['who'], narrow = false): string {
  if (who === 'ai') return narrow ? 'AI' : `Decided by ${brand()} (AI)`;
  if (who === 'human') return 'A person';
  if (who === 'earlier') return 'Earlier answer';
  return 'Recorded as human';
}

function provenWho(row: {
  who: PaqadDecidedRow['who'];
  early_unproven?: boolean;
}): PaqadDecidedRow['who'] {
  return row.early_unproven && row.who === 'human' ? 'recorded' : row.who;
}

const withEarly = (words: string, early: boolean | undefined): string =>
  early ? `${words} (${EARLY_WORDS})` : words;

export function reviewWords(review: string | null): string | null {
  if (review === null) return null;
  if (review === 'accepted') return 'Accepted';
  if (review === 'overruled') return 'Overruled';
  return 'Not reviewed by a person yet';
}

export function waitsWords(waits: string | null): string | null {
  if (waits === 'sensitive') return 'Sensitive, so a person answers';
  if (waits === 'below_bar') return `Still below ${STAR_BAR} stars after 3 retries`;
  return null;
}

export function stepWords(row: Pick<PaqadRatingDecision, 'step' | 'retry'>): string {
  if (row.step === 'earlier-answers') return 'Checking earlier answers';
  if (row.step === 'improver') {
    return row.retry === null ? 'Improving' : `Improving (retry ${row.retry} of ${MAX_RETRIES})`;
  }
  return row.step === 'adjudicator' || row.step === 'auto' ? 'Last check' : 'Rating';
}

export function answerNowWords(id: string): string {
  return `To answer it now, tell Claude your choice for ${id} and why it cannot wait.`;
}

export interface GroupHeadings {
  notRecorded: string;
  rating: string;
  waiting: string;
  decided: string;
}

export interface DecisionRowView {
  key: string;
  id: string;
  file: string;
  dir: 'pending' | 'resolved';
  question: string;
  stars: number | null;
  note: string | null;
  right: string | null;
  readable: boolean;
}

export interface DecisionsView {
  counts: string;
  headings: GroupHeadings;
  hasDecided: boolean;
  empty: string | null;
  notRecorded: PaqadNotRecordedChoice[];
  rating: DecisionRowView[];
  waiting: DecisionRowView[];
  decided: DecisionRowView[];
  showAll: string | null;
  elsewhere: string | null;
}

function rowNote(
  state: PaqadPendingDecision['score_state'],
  lowest: number | null,
): {
  stars: number | null;
  note: string | null;
} {
  if (state === 'mismatch') return { stars: null, note: NOT_MATCHING };
  if (state === 'rated' && lowest !== null) return { stars: lowest, note: null };
  return { stars: null, note: null };
}

function waitingRow(row: PaqadPendingDecision, right = WAITING_WORD): DecisionRowView {
  if (!row.readable) {
    return {
      key: row.id,
      id: row.id,
      file: row.file,
      dir: 'pending',
      question: row.id,
      stars: null,
      note: CANNOT_READ,
      right,
      readable: false,
    };
  }
  const score = rowNote(row.score_state, row.lowest);
  return {
    key: row.id,
    id: row.id,
    file: row.file,
    dir: 'pending',
    question: row.question,
    stars: score.stars,
    note: [waitsWords(row.waits), score.note].filter(Boolean).join('. ') || null,
    right,
    readable: true,
  };
}

function decidedRow(row: PaqadDecidedRow): DecisionRowView {
  if (!row.readable) {
    return {
      key: row.id,
      id: row.id,
      file: row.file,
      dir: 'resolved',
      question: row.id,
      stars: null,
      note: CANNOT_READ,
      right: null,
      readable: false,
    };
  }
  const score = rowNote(row.score_state, row.lowest);
  const review = row.who === 'ai' ? reviewWords(row.review) : null;
  return {
    key: row.id,
    id: row.id,
    file: row.file,
    dir: 'resolved',
    question: row.question,
    stars: score.stars,
    note:
      [withEarly(row.chosen, row.early_unproven), score.note, review].filter(Boolean).join('. ') ||
      null,
    right: decidedWords(provenWho(row), true),
    readable: true,
  };
}

export function showAllWords(total: number): string {
  return `Show all ${total}`;
}

export function decisionsView(snapshot: PaqadHudSnapshot | null, expanded: boolean): DecisionsView {
  const decisions = snapshot?.decisions;
  const counts = decisionCounts(snapshot);
  const waiting = (decisions?.pending ?? []).map((row) => waitingRow(row));
  const rating = (decisions?.rating ?? []).map((row) => waitingRow(row, stepWords(row)));
  const rows = decisions?.resolved_rows ?? [];
  const decided = (expanded ? rows : rows.slice(0, DECIDED_LIMIT)).map(decidedRow);
  const elsewhere = decisions?.elsewhere ?? 0;
  const total = counts.notRecorded + counts.rating + counts.waiting + counts.decided;
  return {
    counts: countWords(snapshot),
    headings: {
      notRecorded: `Not recorded (${counts.notRecorded})`,
      rating: `Being rated (${counts.rating})`,
      waiting: `Waiting for you (${counts.waiting})`,
      decided: `Decided (${counts.decided})`,
    },
    hasDecided: counts.decided > 0,
    empty: total > 0 ? null : decisions?.no_choices ? NO_CHOICE_MADE : DECISIONS_EMPTY,
    notRecorded: decisions?.not_recorded ?? [],
    rating,
    waiting,
    decided,
    showAll: !expanded && rows.length > DECIDED_LIMIT ? showAllWords(rows.length) : null,
    elsewhere: elsewhere > 0 ? `Waiting in other changes: ${elsewhere}` : null,
  };
}

export function starsText(score: number): string {
  return `${score}/5`;
}

function rowLine(row: DecisionRowView, word: string | null, tone?: 'warn'): TableLine {
  const score = row.stars === null ? '' : `${starsText(row.stars)}  `;
  return [
    { text: `  ${row.id}  `, dim: true },
    { text: `${score}${row.question}` },
    ...(row.note ? [{ text: `  ${row.note}`, dim: true }] : []),
    ...(word ? [{ text: `  ${word}`, ...(tone ? { tone } : { dim: true }) }] : []),
  ];
}

function notRecordedLines(choice: PaqadNotRecordedChoice, full: boolean): TableLine[] {
  const row: TableLine = [
    { text: `  ${choice.text}` },
    { text: `  ${choice.place}`, dim: true },
    { text: `  ${NOT_RECORDED_WORD}`, tone: 'warn' },
  ];
  return full && choice.next ? [row, [{ text: `    ${choice.next}`, dim: true }]] : [row];
}

function groupLines(heading: string, rows: readonly TableLine[]): TableLine[] {
  return [[{ text: heading, dim: true }], ...rows];
}

export function decisionLines(snapshot: PaqadHudSnapshot | null, expanded = false): TableLine[] {
  const view = decisionsView(snapshot, expanded);
  const counts = decisionCounts(snapshot);
  const lines: TableLine[] = view.empty ? [[{ text: view.empty }]] : [];
  if (counts.notRecorded > 0) {
    lines.push(
      ...groupLines(
        view.headings.notRecorded,
        view.notRecorded.flatMap((choice) => notRecordedLines(choice, expanded)),
      ),
    );
  }
  if (counts.rating > 0) {
    lines.push(
      ...groupLines(
        view.headings.rating,
        view.rating.map((row) => rowLine(row, row.right)),
      ),
    );
  }
  if (counts.waiting > 0) {
    lines.push(
      ...groupLines(
        view.headings.waiting,
        view.waiting.map((row) => rowLine(row, row.right, 'warn')),
      ),
    );
  }
  if (counts.decided > 0) {
    lines.push(
      ...groupLines(
        view.headings.decided,
        view.decided.map((row) => rowLine(row, row.right)),
      ),
    );
  }
  if (view.showAll) {
    lines.push([
      { text: `${view.showAll}: run ${slash('decisions')} to list every decision`, dim: true },
    ]);
  }
  if (view.elsewhere) lines.push([{ text: view.elsewhere, dim: true }]);
  return lines;
}

type Rec = Record<string, unknown>;

function rec(value: unknown): Rec | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Rec)
    : null;
}

function str(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

function whole(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export interface LensReason {
  key: string;
  lens: number;
  name: string;
  applicable: boolean;
  stars: number | null;
  reason: string;
  evidence: string[];
  missed: string | null;
}

export interface OptionLine {
  key: string;
  label: string;
  chosen: boolean;
  recommended: boolean;
  stars: number | null;
}

export interface OpenedDecision {
  id: string;
  readable: boolean;
  headline: string | null;
  counts: string | null;
  retries: string | null;
  who: string;
  review: string | null;
  mismatch: boolean;
  stars: number | null;
  reasons: LensReason[];
  options: OptionLine[];
  assumptions: string[];
  wayBack: string | null;
  noScores: string | null;
  overrule: string | null;
  guide: string[];
}

export interface OpenedRow {
  id: string;
  who: PaqadDecidedRow['who'] | 'pending' | 'rating';
  review: string | null;
  step?: string;
  reason?: string | null;
  early_unproven?: boolean;
}

export function evidenceWords(pointer: unknown): string | null {
  const item = rec(pointer);
  if (item === null) return null;
  const kind = str(item.kind);
  if (kind === 'file') {
    const line = whole(item.line);
    return `${str(item.path) ?? 'file'}${line === null ? '' : `:${line}`}`;
  }
  if (kind === 'rule') return str(item.rule_id);
  if (kind === 'doc') return `${str(item.path) ?? 'doc'}#${str(item.section) ?? ''}`;
  if (kind === 'decision') return str(item.decision_id);
  if (kind === 'nothing_found') return `Nothing found for ${str(item.search) ?? 'the search'}`;
  return null;
}

function lensReason(entry: Rec): LensReason {
  const number = whole(entry.lens) ?? 0;
  const lens = DECISION_LENSES[number];
  const applicable = entry.applicable !== false;
  const score = applicable ? whole(entry.score) : null;
  const missed = Array.isArray(entry.missed) ? str(entry.missed[0]) : null;
  const check = missed && lens ? (lens.checks[missed] ?? null) : null;
  return {
    key: `lens-${number}`,
    lens: number,
    name: lens?.name ?? `Lens ${number}`,
    applicable,
    stars: score,
    reason: str(entry.reason) ?? NO_REASON,
    evidence: (Array.isArray(entry.evidence) ? entry.evidence : []).flatMap((pointer) => {
      const words = evidenceWords(pointer);
      return words ? [words] : [];
    }),
    missed: score !== null && score < 5 ? check : null,
  };
}

function lowestFirst(left: LensReason, right: LensReason): number {
  if (left.applicable !== right.applicable) return left.applicable ? -1 : 1;
  return (left.stars ?? 0) - (right.stars ?? 0) || left.lens - right.lens;
}

function chosenKeyOf(packet: Rec): string | null {
  return str(packet.chosen) ?? str(rec(packet.human_response)?.chosen_option_key);
}

function wayBackWords(packet: Rec): string | null {
  const undo = rec(packet.undo_class);
  const rule = str(undo?.rule);
  const kind = str(undo?.class);
  if (rule === null) return null;
  return kind === null ? rule : `${kind}: ${rule}`;
}

function parsePacket(text: string | null): unknown {
  try {
    return text === null ? null : JSON.parse(text);
  } catch {
    return null;
  }
}

function openedWho(row: OpenedRow): string {
  if (row.who === 'pending') return 'Waiting for an answer';
  if (row.who === 'rating') return row.step ?? 'Rating';
  const who = provenWho({ who: row.who, early_unproven: row.early_unproven });
  return withEarly(decidedWords(who), row.early_unproven);
}

function guideWords(row: OpenedRow): string[] {
  if (row.who === 'rating') return [NOTHING_NEEDED, answerNowWords(row.id)];
  return row.who === 'pending' && row.reason ? [`${brand()} did not take it: ${row.reason}`] : [];
}

export function openedDecision(
  text: string | null,
  row: OpenedRow,
  state: PaqadDecidedRow['score_state'],
): OpenedDecision {
  const base: OpenedDecision = {
    id: row.id,
    readable: false,
    headline: null,
    counts: null,
    retries: null,
    who: openedWho(row),
    review: row.who === 'ai' ? reviewWords(row.review) : null,
    mismatch: false,
    stars: null,
    reasons: [],
    options: [],
    assumptions: [],
    wayBack: null,
    noScores: null,
    overrule: null,
    guide: guideWords(row),
  };
  const packet = rec(parsePacket(text));
  if (packet === null) return base;
  const chosen = chosenKeyOf(packet) ?? str(packet.recommendation);
  const scores = rec(packet.scores);
  const options = (Array.isArray(packet.options) ? packet.options : []).flatMap((entry) => {
    const option = rec(entry);
    const key = str(option?.option_key);
    return key === null ? [] : [{ key, label: str(option?.label) ?? key }];
  });
  const mismatch = state === 'mismatch';
  const optionLines: OptionLine[] = options
    .map((option) => ({
      key: option.key,
      label: option.label,
      chosen: option.key === chosen,
      recommended:
        (row.who === 'pending' || row.who === 'rating') &&
        option.key === str(packet.recommendation),
      stars: mismatch ? null : whole(rec(scores?.[option.key])?.stars),
    }))
    .sort((a, b) => Number(b.chosen) - Number(a.chosen));
  const picked = rec(chosen === null ? null : scores?.[chosen]);
  const lenses = (Array.isArray(picked?.lenses) ? picked.lenses : []).flatMap((entry) => {
    const lens = rec(entry);
    return lens === null ? [] : [lensReason(lens)];
  });
  const rated = lenses.filter((entry) => entry.applicable && entry.stars !== null);
  const lowest = rated.length === 0 ? null : Math.min(...rated.map((entry) => entry.stars!));
  const retries = whole(rec(packet.retries)?.count);
  const assumptions = (Array.isArray(packet.assumptions) ? packet.assumptions : []).flatMap(
    (item) => {
      const words = str(item);
      return words ? [words] : [];
    },
  );
  const hasScores = scores !== null && lenses.length > 0;
  return {
    ...base,
    readable: true,
    mismatch,
    stars: mismatch || !hasScores ? null : lowest,
    headline:
      mismatch || !hasScores || lowest === null
        ? null
        : `Lowest of ${rated.length} scores: ${lowest} of 5`,
    counts: !hasScores
      ? null
      : `${rated.filter((entry) => entry.stars === 5).length} at 5, ${rated.filter((entry) => entry.stars === 4).length} at 4, ${lenses.filter((entry) => !entry.applicable).length} do not apply`,
    retries: !hasScores ? null : `Retries: ${retries ?? 0}`,
    reasons: hasScores ? [...lenses].sort(lowestFirst) : [],
    options: optionLines,
    assumptions,
    wayBack: wayBackWords(packet),
    noScores: hasScores
      ? null
      : row.who === 'rating'
        ? NOT_RATED_YET
        : (str(packet.recommendation_text) ?? str(packet.rationale) ?? NO_SCORES),
    overrule: row.who === 'ai' ? `Overrule ${row.id}. I choose: ` : null,
  };
}

function optionWord(option: OptionLine): string {
  if (option.recommended) return RECOMMENDED_WORD;
  return option.chosen ? 'Chosen' : 'Other';
}

export function openedLines(view: OpenedDecision): TableLine[] {
  if (!view.readable) return [[{ text: CANNOT_READ, tone: 'warn' }]];
  const lines: TableLine[] = [];
  if (view.mismatch) lines.push([{ text: NOT_MATCHING, tone: 'warn' }]);
  if (view.headline) lines.push([{ text: view.headline }]);
  if (view.counts) lines.push([{ text: view.counts, dim: true }]);
  if (view.retries) lines.push([{ text: view.retries, dim: true }]);
  if (view.noScores) lines.push([{ text: view.noScores, dim: true }]);
  lines.push([{ text: view.who }]);
  for (const words of view.guide) lines.push([{ text: words, dim: true }]);
  if (view.review) lines.push([{ text: view.review, dim: true }]);
  for (const entry of view.reasons) {
    const score = entry.stars === null ? 'does not apply' : starsText(entry.stars);
    lines.push([{ text: `  ${score}  ${entry.name}` }]);
    lines.push([{ text: `    ${entry.reason}`, dim: true }]);
    for (const path of entry.evidence) lines.push([{ text: `    ${path}`, dim: true }]);
    if (entry.missed) lines.push([{ text: `    Missed: ${entry.missed}`, dim: true }]);
  }
  for (const option of view.options) {
    const score = option.stars === null ? '' : `  ${starsText(option.stars)}`;
    lines.push([{ text: `  ${optionWord(option)}: ${option.label}${score}` }]);
  }
  for (const item of view.assumptions) lines.push([{ text: `  Assumed: ${item}`, dim: true }]);
  if (view.wayBack) lines.push([{ text: `  Way back, ${view.wayBack}`, dim: true }]);
  return lines;
}
