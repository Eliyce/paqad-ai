import { isChoiceLine } from '@/core/text/choice-line.js';
import type { SpecEdit } from '@/planning/decision-packet.js';

import { replaceHidden } from './scoring/evidence.js';

export const SPEC_EDITS_FORMAT = [
  {
    heading: '<the heading line the spec line stands under, such as "## Acceptance criteria">',
    before: '<the exact line as it is now, or null to add a line>',
    after: '<the exact new line, or null to remove the line>',
  },
];

const HEADING = /^#{1,6} \S/u;

function lineProblem(line: string): string | null {
  if (line.trim() === '' || /[\r\n]/u.test(line)) return 'must be one line with text';
  if (replaceHidden(line, '') !== line) return 'has a hidden character';
  if (isChoiceLine(line)) return 'is a choice line. Only the script writes those';
  if (/^\s*---\s*$/u.test(line)) return 'starts or ends front matter';
  if (/^\s*#{1,6}\s/u.test(line)) return 'is a heading. Name a heading in "heading" only';
  return null;
}

function readLine(field: string, value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const problem = typeof value === 'string' ? lineProblem(value) : 'must be text or null';
  if (problem !== null) throw new Error(`${field} ${problem}.`);
  return value as string;
}

export function readSpecEdits(field: string, value: unknown): SpecEdit[] {
  if (!Array.isArray(value)) throw new Error(`${field} must be a list.`);
  return value.map((entry, index) => {
    const at = `${field}[${index}]`;
    const item = (entry ?? {}) as Record<string, unknown>;
    const heading = item.heading;
    if (
      typeof heading !== 'string' ||
      !HEADING.test(heading) ||
      replaceHidden(heading, '') !== heading
    ) {
      throw new Error(`${at}.heading must be one heading line, such as "## Invariants".`);
    }
    const before = readLine(`${at}.before`, item.before);
    const after = readLine(`${at}.after`, item.after);
    if (before?.trimEnd() === after?.trimEnd()) throw new Error(`${at} changes nothing.`);
    return { heading, before, after };
  });
}

export function sameSpecEdits(a: SpecEdit[] | undefined, b: SpecEdit[] | undefined): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}
