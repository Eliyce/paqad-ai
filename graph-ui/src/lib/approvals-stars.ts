import type { ApprovalsCompareRow, ApprovalsPauseOption } from './dashboard-types';

export const STAR_TOTAL = 5;

export function starText(stars: number): string {
  const filled = Math.max(0, Math.min(STAR_TOTAL, Math.round(stars)));
  return '\u2605'.repeat(filled) + '\u2606'.repeat(STAR_TOTAL - filled);
}

export function starLabel(stars: number): string {
  return `${Math.max(0, Math.min(STAR_TOTAL, Math.round(stars)))} out of ${STAR_TOTAL}`;
}

export function specLineTexts(option: ApprovalsPauseOption): string[] {
  return (option.spec_edits ?? []).flatMap((edit) => [
    ...(edit.before === null ? [] : [`Removes from the spec: ${edit.before}`]),
    ...(edit.after === null ? [] : [`Writes into the spec: ${edit.after}`]),
  ]);
}

export function optionNote(option: ApprovalsPauseOption): string | null {
  return (
    [option.note, option.weakest].filter((part): part is string => Boolean(part)).join('. ') || null
  );
}

export function compareCell(row: ApprovalsCompareRow, optionKey: string): string {
  const cell = row.cells.find((entry) => entry.option_key === optionKey);
  return cell === undefined || cell.score === null ? 'n/a' : `${cell.score}/5`;
}
