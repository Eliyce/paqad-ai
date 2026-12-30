import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { scoreOption } from '@/decisions/scoring/score.js';
import type { PacketScores } from '@/decisions/scoring/types.js';
import { buildDecisionRows } from '@/hud/decision-rows.js';

import { allLenses } from '../decisions/scoring/fixtures.js';

const CHANGE = 'change-rows-1';

function scoresFor(weak: boolean): PacketScores {
  const strong = scoreOption(allLenses(), 'yes');
  const low = scoreOption(allLenses({ 5: { answers: ['no', 'no', 'yes', 'yes', 'yes'] } }), 'yes');
  return { a: weak ? low : strong, b: strong };
}

describe('AC-16 AC-17 AC-18 the decision rows the Decisions tab reads', () => {
  let root: string;

  function write(dir: 'pending' | 'resolved', id: string, body: Record<string, unknown>) {
    const folder = join(root, '.paqad', 'decisions', dir);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, `${id}.json`), JSON.stringify({ id, ...body }));
  }

  function packet(extra: Record<string, unknown> = {}) {
    return {
      category: 'ux-pattern',
      title: 'Where should review results live?',
      context: 'c',
      options: [
        { option_key: 'a', label: 'In the review file' },
        { option_key: 'b', label: 'In the packet' },
      ],
      recommendation: 'a',
      created_at: '2026-01-01T00:00:00.000Z',
      change: CHANGE,
      ...extra,
    };
  }

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'paqad-rows-'));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('AC-16 lists every resolved row newest first and counts them', () => {
    for (let index = 0; index < 66; index += 1) {
      const stamp = `2026-02-01T00:${String(index).padStart(2, '0')}:00.000Z`;
      write(
        'resolved',
        `D-R${index}`,
        packet({ status: 'resolved', chosen: 'a', resolved_at: stamp }),
      );
    }
    const rows = buildDecisionRows(root, { changeKey: CHANGE, auto: false });
    expect(rows.resolved).toBe(66);
    expect(rows.resolved_rows).toHaveLength(66);
    expect(rows.resolved_rows[0]?.id).toBe('D-R65');
  });

  it('AC-16 puts waiting questions oldest first and counts other changes apart', () => {
    write('pending', 'D-NEW', packet({ created_at: '2026-03-01T00:00:00.000Z' }));
    write('pending', 'D-OLD', packet({ created_at: '2026-01-01T00:00:00.000Z' }));
    write('pending', 'D-OTHER', packet({ change: 'change-other' }));
    const rows = buildDecisionRows(root, { changeKey: CHANGE, auto: false });
    expect(rows.pending.map((entry) => entry.id)).toEqual(['D-OLD', 'D-NEW']);
    expect(rows.elsewhere).toBe(1);
  });

  it('AC-16 reads the lowest lens of the chosen option, never an average', () => {
    write(
      'resolved',
      'D-LOW',
      packet({
        status: 'resolved',
        chosen: 'a',
        resolved_at: '2026-02-01T00:00:00.000Z',
        scores: scoresFor(true),
      }),
    );
    const [row] = buildDecisionRows(root, { changeKey: CHANGE, auto: false }).resolved_rows;
    expect(row).toMatchObject({ lowest: 3, score_state: 'rated', chosen: 'In the review file' });
  });

  it('AC-17 gives no stars when the stored score does not match its answers', () => {
    const scores = scoresFor(true);
    scores.a!.stars = 5;
    write(
      'resolved',
      'D-BAD',
      packet({ status: 'resolved', chosen: 'a', resolved_at: '2026-02-01T00:00:00.000Z', scores }),
    );
    const [row] = buildDecisionRows(root, { changeKey: CHANGE, auto: false }).resolved_rows;
    expect(row).toMatchObject({ lowest: null, score_state: 'mismatch' });
  });

  it('AC-17 keeps a packet that cannot be read as a row with its id', () => {
    const folder = join(root, '.paqad', 'decisions', 'resolved');
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'D-BROKEN.json'), '{ not json');
    const [row] = buildDecisionRows(root, { changeKey: CHANGE, auto: false }).resolved_rows;
    expect(row).toMatchObject({ id: 'D-BROKEN', readable: false });
  });

  it('AC-18 says who decided and keeps old packets as recorded human', () => {
    write(
      'resolved',
      'D-OLDP',
      packet({ status: 'resolved', chosen: 'a', resolved_at: '2026-02-01T00:00:00.000Z' }),
    );
    write(
      'resolved',
      'D-AI',
      packet({
        status: 'resolved',
        chosen: 'a',
        resolved_at: '2026-02-02T00:00:00.000Z',
        decided_by: { kind: 'ai' },
      }),
    );
    write(
      'resolved',
      'D-HUM',
      packet({
        status: 'resolved',
        chosen: 'a',
        resolved_at: '2026-02-03T00:00:00.000Z',
        decided_by: { kind: 'human' },
      }),
    );
    const byId = Object.fromEntries(
      buildDecisionRows(root, { changeKey: CHANGE, auto: false }).resolved_rows.map((row) => [
        row.id,
        row,
      ]),
    );
    expect(byId['D-OLDP']).toMatchObject({ who: 'recorded', review: null });
    expect(byId['D-AI']).toMatchObject({ who: 'ai', review: 'not reviewed' });
    expect(byId['D-HUM']).toMatchObject({ who: 'human', review: null });
  });

  it('AC-18 says why a question waits in auto mode and not with auto off', () => {
    write('pending', 'D-SENS', packet({ sensitive: { sensitive: true, rows: ['x'], flags: [] } }));
    write(
      'pending',
      'D-LOW',
      packet({ scores: { a: scoresFor(true).a, b: scoresFor(true).a }, retries: { count: 3 } }),
    );
    write('pending', 'D-FRESH', packet({ scores: scoresFor(false) }));
    const waits = (auto: boolean) =>
      Object.fromEntries(
        buildDecisionRows(root, { changeKey: CHANGE, auto }).pending.map((row) => [
          row.id,
          row.waits,
        ]),
      );
    expect(waits(true)).toEqual({ 'D-FRESH': null, 'D-LOW': 'below_bar', 'D-SENS': 'sensitive' });
    expect(waits(false)).toEqual({ 'D-FRESH': null, 'D-LOW': null, 'D-SENS': null });
  });
});
