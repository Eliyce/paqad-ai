import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  createPendingDecision,
  readPendingContractPacket,
  writePendingContractPacket,
} from '@/decisions/authoring.js';
import { adjudicate } from '@/decisions/scoring/adjudicate.js';
import { improveDecision } from '@/decisions/scoring/improve.js';
import { scoreDecision } from '@/decisions/scoring/score-check.js';

import { improvementFor, lensRating, option, rateFirst, scoreFile } from './fixtures.js';

const WEAK = {
  5: { answers: ['no', 'no', 'yes', 'yes', 'yes'] as const, short: 'Adds a model call' },
};

describe('AC-2 AC-4 more ways a rating or a re-check is refused', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'paqad-rating-more-'));
    mkdirSync(join(root, '.paqad/configs'), { recursive: true });
    writeFileSync(join(root, 'package.json'), '{\n  "name": "x"\n}\n');
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
    delete process.env.SE_AGENT_ID;
  });

  function open(title: string, category = 'architecture-path'): string {
    return createPendingDecision(root, {
      category,
      title,
      context: 'Pick where review results are kept.',
      options: [
        { option_key: 'inline', label: 'In the review file' },
        { option_key: 'ledger', label: 'In the ledger' },
      ],
      change: 'change-more',
      scored: true,
    }).id;
  }

  const good = () => scoreFile(option('inline'), option('ledger'));
  const packetOf = (id: string) => readPendingContractPacket(root, id)!;

  it('refuses a reason that is only markup, a lens that is not an object, and evidence that is not a list', () => {
    const id = open('Where do results live more a?');
    const withLens = (lens: unknown) =>
      scoreFile({ option_key: 'inline', lenses: [lens as never] }, option('ledger'));
    expect(() =>
      scoreDecision(
        root,
        id,
        scoreFile(option('inline', { 3: { reason: '<b></b>' } }), option('ledger')),
      ),
    ).toThrow(/empty once markup is removed/);
    expect(() => scoreDecision(root, id, withLens('text'))).toThrow(/must be an object/);
    expect(() =>
      scoreDecision(root, id, withLens({ ...lensRating(1), evidence: 'src/a.ts' })),
    ).toThrow(/evidence must be a list/);
  });

  it('uses the easy default undo class for a reversible category', () => {
    const id = open('Where do results live more b?', 'ux-pattern');
    scoreDecision(root, id, good());
    expect(packetOf(id).undo_class?.class).toMatch(/easy|costly/);
    expect(packetOf(id).undo_class?.by_option).toBeDefined();
  });

  it('writes the best-of text when the retries are spent and every option is still low', () => {
    const id = open('Where do results live more c?');
    const lowBoth = () =>
      scoreFile(option('inline', WEAK as never), option('ledger', WEAK as never));
    rateFirst(root, id, lowBoth());
    for (let index = 1; index <= 3; index += 1) {
      process.env.SE_AGENT_ID = 'improver-1';
      improveDecision(root, id, improvementFor(root, id, lowBoth(), `t${index}`));
      process.env.SE_AGENT_ID = 'rater-1';
      scoreDecision(root, id, lowBoth());
    }
    delete process.env.SE_AGENT_ID;
    expect(packetOf(id).recommendation_text).toMatch(
      /Best of these at \d of 5 stars after 3 retries/,
    );
    const outcome = adjudicate(
      root,
      id,
      { adjudicator: { agent: 'paqad-adjudicator' }, flips: [] },
      { agentId: 'judge' },
    );
    expect(outcome.next).toBe('person');
    expect(packetOf(id).recommendation_text).toMatch(/Best of these at/);
  });

  it('refuses a strike on a lens that does not apply, and takes one with evidence', () => {
    const id = open('Where do results live more d?');
    rateFirst(
      root,
      id,
      scoreFile(
        {
          option_key: 'inline',
          lenses: [
            ...option('inline').lenses.filter((entry) => entry.lens !== 4),
            lensRating(4, 'all-yes', { applicable: false }),
          ],
        },
        option('ledger'),
      ),
    );
    const judge = { agentId: 'judge' };
    expect(() =>
      adjudicate(
        root,
        id,
        {
          adjudicator: { agent: 'j' },
          flips: [{ option_key: 'inline', lens: 4, check: '4.2', why: 'x' }],
        },
        judge,
      ),
    ).toThrow(/does not apply/);
    expect(() =>
      adjudicate(
        root,
        id,
        {
          adjudicator: { agent: 'j' },
          flips: [
            {
              option_key: 'ledger',
              lens: 2,
              check: '2.2',
              why: 'x',
              evidence: { kind: 'file', path: 'nope.ts' },
            },
          ],
        },
        judge,
      ),
    ).toThrow(/does not exist/);
    const outcome = adjudicate(
      root,
      id,
      {
        adjudicator: { agent: 'j' },
        flips: [
          {
            option_key: 'ledger',
            lens: 2,
            check: '2.2',
            why: 'The file shows it',
            evidence: { kind: 'file', path: 'package.json', line: 1 },
          },
        ],
      },
      judge,
    );
    expect(outcome.flips).toBe(1);
    expect(packetOf(id).adjudication?.flips[0]).toMatchObject({
      option_key: 'ledger',
      check: '2.2',
    });
  });

  it('adds the unproven reason to a packet that has no retry record yet', () => {
    const id = open('Where do results live more e?');
    rateFirst(root, id, good());
    const packet = packetOf(id);
    delete (packet as { retries?: unknown }).retries;
    writePendingContractPacket(root, packet);
    adjudicate(root, id, { adjudicator: { agent: 'j' }, flips: [] });
    expect(packetOf(id).retries?.independence).toMatchObject({ independent: false });
    expect(packetOf(id).retries?.count).toBe(0);
  });
});
