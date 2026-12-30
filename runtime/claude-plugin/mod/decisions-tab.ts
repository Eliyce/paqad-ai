import { DECISION_LENSES } from './decision-lenses';
import { slash } from './command-name';
import { brand } from './shell';
import type { TableLine } from './table';
import type { PaqadDecidedRow, PaqadHudSnapshot, PaqadPendingDecision } from './types';

export const DECISIONS_EMPTY = 'No decisions for this change yet.';
export const DECIDED_LIMIT = 10;
export const NOT_MATCHING = 'Score does not match its answers';
export const CANNOT_READ = 'Cannot be read';
export const NO_REASON = 'No reason recorded';
export const NO_SCORES = 'Not rated. This decision has no scores.';
export const WAITING_WORD = 'Waiting';
export const STAR_BAR = 4;
export const DECISIONS_DIRS = {
  pending: '.paqad/decisions/pending',
  resolved: '.paqad/decisions/resolved',
};

export function decidedWords(who: PaqadDecidedRow['who'], narrow = false): string {
  if (who === 'ai') return narrow ? 'AI' : `Decided by ${brand()} (AI)`;
  if (who === 'human') return 'A person';
  return 'Recorded as human';
}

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
  empty: string | null;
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

function waitingRow(row: PaqadPendingDecision): DecisionRowView {
  if (!row.readable) {
    return {
      key: row.id,
      id: row.id,
      file: row.file,
      dir: 'pending',
      question: row.id,
      stars: null,
      note: CANNOT_READ,
      right: WAITING_WORD,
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
    right: WAITING_WORD,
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
    note: [row.chosen, score.note, review].filter(Boolean).join('. ') || null,
    right: decidedWords(row.who, true),
    readable: true,
  };
}

export function showAllWords(total: number): string {
  return `Show all ${total}`;
}

export function decisionsView(snapshot: PaqadHudSnapshot | null, expanded: boolean): DecisionsView {
  const decisions = snapshot?.decisions;
  const waiting = (decisions?.pending ?? []).map(waitingRow);
  const rows = decisions?.resolved_rows ?? [];
  const decided = (expanded ? rows : rows.slice(0, DECIDED_LIMIT)).map(decidedRow);
  const elsewhere = decisions?.elsewhere ?? 0;
  return {
    empty: waiting.length + rows.length === 0 ? DECISIONS_EMPTY : null,
    waiting,
    decided,
    showAll: !expanded && rows.length > DECIDED_LIMIT ? showAllWords(rows.length) : null,
    elsewhere: elsewhere > 0 ? `Waiting in other changes: ${elsewhere}` : null,
  };
}

export function starsText(score: number): string {
  return `${score}/5`;
}

function rowLine(row: DecisionRowView, word: string | null): TableLine {
  const score = row.stars === null ? '' : `${starsText(row.stars)}  `;
  return [
    { text: `  ${row.id}  `, dim: true },
    { text: `${score}${row.question}` },
    ...(row.note ? [{ text: `  ${row.note}`, dim: true }] : []),
    ...(word ? [{ text: `  ${word}`, tone: 'warn' as const }] : []),
  ];
}

export function decisionLines(snapshot: PaqadHudSnapshot | null, expanded = false): TableLine[] {
  const view = decisionsView(snapshot, expanded);
  if (view.empty) return [[{ text: view.empty }]];
  const lines: TableLine[] = [];
  if (view.waiting.length > 0) {
    lines.push([{ text: 'Waiting for you', dim: true }]);
    lines.push(...view.waiting.map((row) => rowLine(row, WAITING_WORD)));
  }
  if (view.decided.length > 0) {
    lines.push([{ text: 'Decided', dim: true }]);
    lines.push(
      ...view.decided.map((row) => {
        const who = row.right ? `  ${row.right}` : '';
        return [...rowLine(row, null), ...(who ? [{ text: who, dim: true }] : [])];
      }),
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

export function openedDecision(
  text: string | null,
  row: { id: string; who: PaqadDecidedRow['who'] | 'pending'; review: string | null },
  state: PaqadDecidedRow['score_state'],
): OpenedDecision {
  const base: OpenedDecision = {
    id: row.id,
    readable: false,
    headline: null,
    counts: null,
    retries: null,
    who: row.who === 'pending' ? 'Waiting for an answer' : decidedWords(row.who),
    review: row.who === 'ai' ? reviewWords(row.review) : null,
    mismatch: false,
    stars: null,
    reasons: [],
    options: [],
    assumptions: [],
    wayBack: null,
    noScores: null,
    overrule: null,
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
      : (str(packet.recommendation_text) ?? str(packet.rationale) ?? NO_SCORES),
    overrule: row.who === 'ai' ? `Overrule ${row.id}. I choose: ` : null,
  };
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
    lines.push([{ text: `  ${option.chosen ? 'Chosen' : 'Other'}: ${option.label}${score}` }]);
  }
  for (const item of view.assumptions) lines.push([{ text: `  Assumed: ${item}`, dim: true }]);
  if (view.wayBack) lines.push([{ text: `  Way back, ${view.wayBack}`, dim: true }]);
  return lines;
}
