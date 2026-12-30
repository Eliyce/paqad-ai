import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createDecisionCommand } from '@/cli/commands/decision.js';

import {
  createPendingDecision,
  readPendingContractPacket,
  resolvePendingDecision,
} from '@/decisions/authoring.js';
import { suggestEarlierAnswer } from '@/decisions/earlier-answers.js';
import {
  REPLAY_KEY_FILE,
  extractReplayCases,
  runReplay,
  type ReplayRatings,
} from '@/decisions/scoring/replay.js';

import { option } from './fixtures.js';

const MISS = { 3: { answers: ['no', 'yes', 'yes', 'yes', 'yes'] as const, short: 'Extra code' } };

describe('AC-26 the replay counts matches and never claims a go', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'paqad-replay-'));
  });

  afterEach(() => rmSync(root, { recursive: true, force: true }));

  function clearEarlier(id: string): void {
    if (readPendingContractPacket(root, id)?.earlier_check?.status === 'required') {
      suggestEarlierAnswer(root, id, { none: true, reason: 'test' });
    }
  }

  function seed(category: string, title: string, chosen: 'a' | 'b', recommendation = 'a'): string {
    const { id } = createPendingDecision(root, {
      category,
      title,
      context: 'Context for the question.',
      options: [
        { option_key: 'a', label: 'Option A' },
        { option_key: 'b', label: 'Option B' },
      ],
      recommendation,
    });
    clearEarlier(id);
    resolvePendingDecision(root, id, chosen, 'because', { decidedBy: { kind: 'human' } });
    return id;
  }

  function seedMany(): void {
    for (let index = 0; index < 15; index += 1)
      seed('architecture-path', `Accepted question ${index}?`, 'a');
    for (let index = 0; index < 14; index += 1)
      seed('architecture-path', `Overruled question ${index}?`, 'b');
  }

  it('takes 13 accepted and 13 overruled, and hides the answer and the old recommendation', () => {
    seedMany();
    const { cases, key, short } = extractReplayCases(root);
    expect(cases).toHaveLength(26);
    expect(key.filter((entry) => entry.kind === 'accepted')).toHaveLength(13);
    expect(key.filter((entry) => entry.kind === 'overruled')).toHaveLength(13);
    expect(short).toEqual({});
    const printed = JSON.stringify(cases);
    expect(printed).not.toContain('recommendation');
    expect(printed).not.toContain('chosen');
    expect(printed).not.toContain('because');
    expect(Object.keys(cases[0]).sort()).toEqual([
      'case_id',
      'context',
      'created_at',
      'options',
      'question',
    ]);
  });

  it('leaves out fixed questions, authoring questions, AI answers and undecided ones', () => {
    seed('fix.proof_method', 'Proof for this fix?', 'b');
    seed('authoring.overlap', 'Does this skill overlap?', 'b');
    seed('delivery.open_pr', 'Open a pull request for this change?', 'b');
    seed('workflow-or-tool', 'Slice w1 failed its gate after its last attempt', 'b');
    const ai = createPendingDecision(root, {
      category: 'architecture-path',
      title: 'An AI answered question?',
      context: 'c',
      options: [
        { option_key: 'a', label: 'A' },
        { option_key: 'b', label: 'B' },
      ],
      recommendation: 'a',
    }).id;
    clearEarlier(ai);
    resolvePendingDecision(root, ai, 'b', '', { decidedBy: { kind: 'ai', agent: 'x' } });
    createPendingDecision(root, {
      category: 'architecture-path',
      title: 'Still waiting question?',
      context: 'c',
      options: [
        { option_key: 'a', label: 'A' },
        { option_key: 'b', label: 'B' },
      ],
      recommendation: 'a',
    });
    seed('architecture-path', 'The one that counts?', 'b');
    const { cases, short } = extractReplayCases(root);
    expect(cases.map((entry) => entry.question)).toEqual(['The one that counts?']);
    expect(short).toEqual({ accepted: 0, overruled: 1 });
  });

  function ratingsPickingOwner(
    key: ReturnType<typeof extractReplayCases>['key'],
    matchAccepted: number,
    matchOverruled: number,
  ): ReplayRatings {
    let accepted = 0;
    let overruled = 0;
    return {
      cases: key.map((entry) => {
        const counter = entry.kind === 'accepted' ? accepted++ : overruled++;
        const want = entry.kind === 'accepted' ? matchAccepted : matchOverruled;
        const owner = entry.chosen;
        const other = owner === 'a' ? 'b' : 'a';
        const ownerWins = counter < want;
        return {
          case_id: entry.case_id,
          options: [option(owner, ownerWins ? {} : MISS), option(other, ownerWins ? MISS : {})],
        };
      }),
    };
  }

  it('prints the standing against the go and no-go lines without calling a go itself', () => {
    seedMany();
    const { key } = extractReplayCases(root);
    const go = runReplay(ratingsPickingOwner(key, 12, 6), key);
    expect(go.accepted).toMatchObject({ matched: 12, total: 13, standing: 'meets the go line' });
    expect(go.overruled).toMatchObject({ matched: 6, total: 13, standing: 'meets the go line' });
    const noGo = runReplay(ratingsPickingOwner(key, 11, 3), key);
    expect(noGo.accepted.standing).toBe('at or under the no-go line');
    expect(noGo.overruled.standing).toBe('at or under the no-go line');
    const between = runReplay(ratingsPickingOwner(key, 13, 4), key);
    expect(between.overruled.standing).toBe('in between');
    const text = go.table.join('\n');
    expect(text).toContain('| Accepted | 12 of 13 |');
    expect(text).toContain('paqad never calls a go');
    expect(text).toContain('change the checks and run the replay again');
    expect(text).not.toMatch(/\bGO\b/);
  });

  it('FR-27 counts the retries each case used, up to three, and prints the total', () => {
    seedMany();
    const { key } = extractReplayCases(root);
    const ratings = ratingsPickingOwner(key, 13, 13);
    ratings.cases[0].retries = 2;
    ratings.cases[1].retries = 3;
    const report = runReplay(ratings, key);
    expect(report.retries).toEqual({ total: 5, cases_retried: 2, most: 3 });
    expect(report.table.join('\n')).toContain('Retries: 5 in total across 2 cases, at most 3');
    ratings.cases[2].retries = 4;
    const refused = runReplay(ratings, key);
    expect(refused.rows[2]).toMatchObject({ matched: false });
    expect(refused.rows[2].note).toMatch(/from 0 to 3/);
  });

  it('counts a missing or refused rating as a miss and says why', () => {
    seedMany();
    const { key } = extractReplayCases(root);
    const ratings = ratingsPickingOwner(key, 13, 13);
    ratings.cases = ratings.cases.slice(1);
    ratings.cases[0].options[0].lenses[0].reason = 'Quicker to build.';
    const report = runReplay(ratings, key);
    expect(report.rows[0]).toMatchObject({ picked: null, matched: false, note: 'no rating given' });
    expect(report.rows[1].note).toMatch(/argues from build effort/);
    expect(report.accepted.matched).toBe(11);
  });

  it('runs from the command line: cases keep the key in the ledger, run prints the table', async () => {
    seedMany();
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createDecisionCommand().parseAsync(['replay', 'cases', '--project-root', root], {
      from: 'user',
    });
    const printed = JSON.parse(String(log.mock.calls[0][0])) as { cases: unknown[] };
    expect(printed.cases).toHaveLength(26);
    expect(String(log.mock.calls[0][0])).not.toContain('chosen');
    const key = JSON.parse(readFileSync(join(root, REPLAY_KEY_FILE), 'utf8')) as ReturnType<
      typeof extractReplayCases
    >['key'];
    expect(key).toHaveLength(26);
    const file = join(root, 'ratings.json');
    writeFileSync(file, JSON.stringify(ratingsPickingOwner(key, 12, 6)));
    log.mockClear();
    await createDecisionCommand().parseAsync(['replay', 'run', file, '--project-root', root], {
      from: 'user',
    });
    expect(String(log.mock.calls[0][0])).toContain('| Accepted | 12 of 13 |');
    vi.restoreAllMocks();
  });
});
