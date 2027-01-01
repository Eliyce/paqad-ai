import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { buildApprovalsFeed } from '@/dashboard/approvals.js';
import {
  createPendingDecision,
  readPendingContractPacket,
  resolvePendingDecision,
  writePendingContractPacket,
} from '@/decisions/authoring.js';
import { checkDecision } from '@/decisions/earlier-answers.js';
import { adjudicate } from '@/decisions/scoring/adjudicate.js';
import { takeAutoPick } from '@/decisions/scoring/auto-pick.js';
import { recordAutoAtStart } from '@/decisions/scoring/auto.js';
import { LENSES, LENS_ORDER_FOR_TIES, lensByNumber } from '@/decisions/scoring/lenses.js';
import { rateBrief } from '@/decisions/scoring/rate-brief.js';
import { firstRound } from '@/decisions/scoring/retries.js';
import { decisionRoad } from '@/decisions/scoring/road.js';
import { scoreOption, scoresMatchAnswers } from '@/decisions/scoring/score.js';

import {
  allLenses,
  improveThenRate,
  lensRating,
  oldOptionScore,
  option,
  rateFirst,
  scoreFile,
} from './fixtures.js';

const WEAK = {
  5: { answers: ['no', 'no', 'yes', 'yes', 'yes'] as const, short: 'Adds a model call' },
};

describe('the two privacy points', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'paqad-privacy-'));
    mkdirSync(join(root, '.paqad/configs'), { recursive: true });
    writeFileSync(join(root, 'package.json'), '{\n  "name": "x"\n}\n');
    writeFileSync(join(root, '.paqad/configs/decisions.yaml'), 'schema_version: 1\nauto: true\n');
    recordAutoAtStart(root, 'change-privacy');
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  const open = () =>
    createPendingDecision(root, {
      category: 'architecture-path',
      title: 'How are ferry trips counted?',
      context: 'Two ways fit.',
      options: [
        { option_key: 'inline', label: 'Count the tickets' },
        { option_key: 'ledger', label: 'Count the gates' },
      ],
      change: 'change-privacy',
      scored: true,
    }).id;
  const strong = () => scoreFile(option('inline'), option('ledger'));
  const packetOf = (id: string) => readPendingContractPacket(root, id)!;

  function openRatedOnOldPoints(overrides: Parameters<typeof oldOptionScore>[0] = {}): string {
    const id = open();
    const scores = { inline: oldOptionScore(overrides), ledger: oldOptionScore() };
    writePendingContractPacket(root, {
      ...packetOf(id),
      recommendation: 'ledger',
      scores,
      retries: { ...firstRound(scores).retries, raters: ['rater-old'] },
      score_check: { status: 'done', lens_version: '1', rated_by: 'rater-old' },
      adjudication: {
        status: 'done',
        agent: 'paqad-adjudicator',
        agent_id: 'judge-old',
        flips: [],
        at: '2026-12-30T10:00:00.000Z',
      },
    });
    return id;
  }

  it('AC-23 the brief asks 13 points and takes the count from the list', () => {
    const brief = rateBrief(root, open());
    expect(brief.lenses.map((lens) => lens.lens)).toEqual(LENSES.map((lens) => lens.number));
    expect(brief.lenses.at(-2)?.name).toBe('Private for users');
    expect(brief.lenses.at(-1)?.name).toBe('Private for the business');
    expect(brief.how.join(' ')).toContain(`all ${LENSES.length} lenses`);
    expect(() => scoreOption([...allLenses(), lensRating(12)], 'yes')).toThrow(
      /Lens 12 does not exist/,
    );
  });

  it.each([
    [13, 'no', 0],
    [13, 'unknown', 1],
    [14, 'no', 1],
    [14, 'unknown', 0],
  ] as const)('AC-24 %s with %s on must check %s stays below the bar', (lens, answer, position) => {
    const answers = ['yes', 'yes', 'yes', 'yes', 'yes'].map((yes, at) =>
      at === position ? answer : yes,
    ) as never;
    expect(scoreOption(allLenses({ [lens]: { answers } }), 'yes').stars).toBe(3);
    const id = open();
    const failing = { [lens]: { answers } };
    rateFirst(root, id, scoreFile(option('inline', failing), option('ledger', failing)));
    expect(packetOf(id).recommendation_text).not.toMatch(/^Recommended by/);
    expect(takeAutoPick(root, id).taken).toBe(false);
  });

  it('AC-25 the must checks name hidden tracking and leaked data, and allow open monitoring', () => {
    const [users, business] = [13, 14].map((number) => lensByNumber(number)!.checks);
    expect(users[0].text).toMatch(/without telling them.*hidden in software with another purpose/);
    expect(users[1].text).toMatch(/beyond what was openly requested/);
    expect(business[0].text).toMatch(/secretly watch the business or its staff/);
    expect(business[1].text).toMatch(/private business information.*without access to it today/);
    for (const check of [users[0], business[0]]) {
      expect(check.text).toMatch(/Open, requested monitoring and an open record of who did/);
    }
  });

  it('AC-27 an option with no privacy effect keeps its stars', () => {
    const rated = scoreOption(allLenses(), 'yes');
    expect(rated.stars).toBe(5);
    expect(rated.lenses.filter((lens) => lens.lens > 12).map((lens) => lens.score)).toEqual([5, 5]);
  });

  it('AC-28 a question rated on the old point shows its saved stars, open and answered', () => {
    const answers = ['yes', 'yes', 'no', 'yes', 'yes'] as never;
    const id = openRatedOnOldPoints({ 12: { answers, short: 'Moves data' } });
    expect(scoresMatchAnswers(packetOf(id).scores!.inline)).toBe(true);
    const shown = buildApprovalsFeed(root).pauses.find((pause) => pause.id === id)!;
    expect(shown.options.map((entry) => [entry.option_key, entry.stars, entry.note])).toEqual([
      ['ledger', 5, null],
      ['inline', 4, null],
    ]);
    expect(shown.compare.map((row) => row.lens)).toEqual(['Private and compliant']);
    const asked = checkDecision(root, id) as { question: { header: string } };
    expect(asked.question.header).toMatch(/rated these on 12 points\. They differ on 1\./);
    resolvePendingDecision(root, id, 'ledger', '', { decidedBy: { kind: 'human' } });
    const file = JSON.parse(
      readFileSync(join(root, '.paqad/decisions/resolved', `${id}.json`), 'utf8'),
    ) as { scores: Record<string, ReturnType<typeof oldOptionScore>> };
    expect(scoresMatchAnswers(file.scores.inline)).toBe(true);
  });

  it('AC-29 auto refuses a rating without the two points, whatever version it claims', () => {
    const id = openRatedOnOldPoints();
    for (const version of ['1', '2']) {
      const packet = packetOf(id);
      writePendingContractPacket(root, {
        ...packet,
        score_check: { ...packet.score_check!, lens_version: version },
      });
      const road = decisionRoad(root, packetOf(id));
      expect(road.step).toBe('person');
      expect(road.reason).toMatch(/before the two privacy points/);
      expect(takeAutoPick(root, id)).toMatchObject({ taken: false });
    }
    expect(checkDecision(root, id)).toMatchObject({
      question: { question: expect.any(String) },
      next_step: { reason: expect.stringMatching(/before the two privacy points/) },
    });
  });

  it('AC-29 a due retry rates an old question on the new points, and auto may then take it', () => {
    const id = openRatedOnOldPoints(WEAK as never);
    expect(decisionRoad(root, packetOf(id)).step).toBe('improver');
    improveThenRate(root, id, strong(), 'v1');
    adjudicate(
      root,
      id,
      { adjudicator: { agent: 'paqad-adjudicator' }, flips: [] },
      { agentId: 'judge-new' },
    );
    expect(takeAutoPick(root, id)).toMatchObject({ taken: true });
  });

  it('AC-31 points 13 and 14 stand where 12 stood when a tie is broken', () => {
    expect(LENS_ORDER_FOR_TIES.slice(0, 7)).toEqual([1, 8, 9, 12, 13, 14, 2]);
  });
});
