import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { scoreOption } from '@/decisions/scoring/score.js';
import { buildDecisionRows } from '@/hud/decision-rows.js';

import { allLenses } from '../decisions/scoring/fixtures.js';

const CHANGE = 'change-rows-edges';

describe('AC-16 AC-17 the decision rows cope with odd and unreadable files', () => {
  let root: string;

  function raw(dir: 'pending' | 'resolved', file: string, text: string) {
    const folder = join(root, '.paqad', 'decisions', dir);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, file), text);
  }

  function write(dir: 'pending' | 'resolved', id: string, body: Record<string, unknown>) {
    raw(dir, `${id}.json`, JSON.stringify({ id, change: CHANGE, ...body }));
  }

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'paqad-rows-edges-'));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  const strong = () => scoreOption(allLenses(), 'yes');
  const weak = () =>
    scoreOption(allLenses({ 5: { answers: ['no', 'no', 'yes', 'yes', 'yes'] } }), 'yes');

  it('returns nothing for a project with no decisions folder', () => {
    expect(buildDecisionRows(root, { changeKey: CHANGE, auto: false })).toEqual({
      pending: [],
      resolved: 0,
      resolved_rows: [],
      elsewhere: 0,
      rating: [],
    });
  });

  it('keeps an unreadable file as an unreadable row, and counts other changes as elsewhere', () => {
    raw('pending', 'D-BAD.json', '{ not json');
    raw('resolved', 'D-BADR.json', '[1, 2]');
    write('pending', 'D-OTHER', { change: 'another', title: 'q' });
    write('pending', 'D-OK', { title: 'Q?' });
    const rows = buildDecisionRows(root, { changeKey: CHANGE, auto: false });
    expect(rows.elsewhere).toBe(1);
    expect(rows.pending.map((row) => [row.id, row.readable])).toEqual([
      ['D-BAD', false],
      ['D-OK', true],
    ]);
    expect(rows.resolved_rows).toEqual([
      expect.objectContaining({ id: 'D-BADR', readable: false }),
    ]);
    expect(buildDecisionRows(root, { changeKey: null, auto: false }).elsewhere).toBe(2);
  });

  it('shortens a long question, and reads the id and the label from the older shapes', () => {
    write('resolved', 'D-OLD', {
      decision_id: 'D-FROM-FIELD',
      id: undefined,
      question: `${'word '.repeat(40)}end`,
      options: [{ option_key: 'x', label: 'The x way' }, 'text'],
      human_response: { chosen_option_key: 'x', responded_at: '2026-03-01T00:00:00.000Z' },
      decided_by: { kind: 'human' },
    });
    write('resolved', 'D-LOST', {
      chosen: 'gone',
      options: 'none',
      decided_by: { kind: 'ai' },
      review: 'accepted',
      created_at: '2026-03-02T00:00:00.000Z',
    });
    const rows = buildDecisionRows(root, { changeKey: CHANGE, auto: false });
    const old = rows.resolved_rows.find((row) => row.id === 'D-FROM-FIELD')!;
    expect(old.question.endsWith('\u2026')).toBe(true);
    expect(old).toMatchObject({
      chosen: 'The x way',
      who: 'human',
      at: '2026-03-01T00:00:00.000Z',
    });
    const lost = rows.resolved_rows.find((row) => row.id === 'D-LOST')!;
    expect(lost).toMatchObject({ chosen: 'gone', who: 'ai', review: 'accepted' });
    expect(rows.resolved_rows[0].id).toBe('D-LOST');
  });

  it('marks a score that does not match its answers, and one with no such option', () => {
    const tampered = { ...weak(), lenses: weak().lenses.map((lens) => ({ ...lens, score: 5 })) };
    write('pending', 'D-MISMATCH', { recommendation: 'a', scores: { a: tampered } });
    write('pending', 'D-NOLENSES', { recommendation: 'a', scores: { a: { stars: 5 } } });
    write('pending', 'D-NOKEY', { recommendation: 'zzz', scores: { a: strong() } });
    write('pending', 'D-EMPTY', { recommendation: 'a', scores: {} });
    write('pending', 'D-NORECO', { scores: { a: strong() } });
    const states = Object.fromEntries(
      buildDecisionRows(root, { changeKey: CHANGE, auto: false }).pending.map((row) => [
        row.id,
        row.score_state,
      ]),
    );
    expect(states).toEqual({
      'D-MISMATCH': 'mismatch',
      'D-NOLENSES': 'mismatch',
      'D-NOKEY': 'unrated',
      'D-EMPTY': 'unrated',
      'D-NORECO': 'unrated',
    });
  });

  it('says why a question waits for a person once auto is on', () => {
    write('pending', 'D-SENS', { sensitive: { sensitive: true } });
    write('pending', 'D-SPENT', {
      recommendation: 'a',
      scores: { a: weak() },
      retries: { count: 3 },
    });
    write('pending', 'D-GOOD', {
      recommendation: 'a',
      scores: { a: strong() },
      retries: { count: 3 },
    });
    write('pending', 'D-EARLY', { recommendation: 'a', scores: { a: weak() }, retries: {} });
    write('pending', 'D-PLAIN', {});
    const waits = (auto: boolean) =>
      Object.fromEntries(
        buildDecisionRows(root, { changeKey: CHANGE, auto }).pending.map((row) => [
          row.id,
          row.waits,
        ]),
      );
    expect(waits(true)).toEqual({
      'D-SENS': 'sensitive',
      'D-SPENT': 'below_bar',
      'D-GOOD': null,
      'D-EARLY': null,
      'D-PLAIN': null,
    });
    expect(Object.values(waits(false)).every((value) => value === null)).toBe(true);
  });
});
