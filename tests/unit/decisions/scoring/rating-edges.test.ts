import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createPendingDecision, readPendingContractPacket } from '@/decisions/authoring.js';
import { improveDecision } from '@/decisions/scoring/improve.js';
import {
  markQuestionNotRated,
  scoreDecision,
  scoreOutcomeFor,
} from '@/decisions/scoring/score-check.js';
import {
  lensLabel,
  recomputedStars,
  scoresMatchAnswers,
  scoreOption,
  weakestLens,
  weakestPointText,
} from '@/decisions/scoring/score.js';
import type { OptionScore } from '@/decisions/scoring/types.js';

import { allLenses, improvementFor, lensRating, option, rateFirst, scoreFile } from './fixtures.js';

const WEAK = {
  5: { answers: ['no', 'no', 'yes', 'yes', 'yes'] as const, short: 'Adds a model call' },
};

describe('AC-2 AC-6 a rating that is not whole is refused, with the reason', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'paqad-rating-edges-'));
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
      change: 'change-rating-edges',
      scored: true,
    }).id;
  }

  const good = () => scoreFile(option('inline'), option('ledger'));
  const packetOf = (id: string) => readPendingContractPacket(root, id)!;

  it('refuses ratings with the wrong set of options', () => {
    const id = open('Where do results live rating a?');
    const refuse = (file: unknown, pattern: RegExp) =>
      expect(() => scoreDecision(root, id, file)).toThrow(pattern);
    refuse('nope', /object with an options list/);
    refuse(scoreFile(option('inline')), /covers 2 to 5 options/);
    refuse(scoreFile(option('inline'), option('inline')), /rated twice/);
    refuse(scoreFile(option('inline'), option('zzz')), /not one of the question's options/);
    refuse(scoreFile({ lenses: [] } as never, option('ledger')), /has no option_key/);
    refuse(
      scoreFile({ option_key: 'inline', lenses: 'no' } as never, option('ledger')),
      /lenses must be a list/,
    );
  });

  it('asks the question as not rated after the third refusal', () => {
    const id = open('Where do results live rating b?');
    for (let index = 0; index < 2; index += 1) {
      expect(() => scoreDecision(root, id, 'nope')).toThrow(/options list/);
    }
    expect(() => scoreDecision(root, id, 'nope')).toThrow(/asked as not rated/);
    expect(packetOf(id).score_check?.not_rated).toMatch(/refused 3 times/);
  });

  it('refuses a low lens with no short line and unusual answers', () => {
    const id = open('Where do results live rating c?');
    const noShort = scoreFile(
      option('inline', { 5: { answers: ['no', 'yes', 'yes', 'yes', 'yes'], short: undefined } }),
      option('ledger'),
    );
    expect(() => scoreDecision(root, id, noShort)).toThrow(/no short line/);
    const wrongCount = scoreFile(
      option('inline', { 2: { answers: ['yes', 'yes'] } }),
      option('ledger'),
    );
    expect(() => scoreDecision(root, id, wrongCount)).toThrow(/needs 4 yes or no answers|needs 5/);
    const badAnswer = scoreFile(
      option('inline', { 2: { answers: ['maybe', 'yes', 'yes', 'yes', 'yes'] as never } }),
      option('ledger'),
    );
    expect(() => scoreDecision(root, id, badAnswer)).toThrow(/must be yes, no or unknown/);
    const noEvidence = scoreFile(option('inline', { 3: { evidence: [] } }), option('ledger'));
    expect(() => scoreDecision(root, id, noEvidence)).toThrow(/no evidence/);
    const noReason = scoreFile(option('inline', { 3: { reason: ' ' } }), option('ledger'));
    expect(() => scoreDecision(root, id, noReason)).toThrow(/reason/);
    const neverNa = scoreFile(option('inline', { 1: { applicable: false } }), option('ledger'));
    expect(() => scoreDecision(root, id, neverNa)).toThrow(/never be marked not applicable/);
    const missingLens = scoreFile(
      { option_key: 'inline', lenses: allLenses().slice(0, 11) },
      option('ledger'),
    );
    expect(() => scoreDecision(root, id, missingLens)).toThrow();
  });

  it('keeps a stated undo class, the assumptions and sensitive flags, and refuses a bad class', () => {
    const id = open('Where do results live rating d?');
    expect(() =>
      scoreDecision(
        root,
        id,
        scoreFile(option('inline', {}, { undo_class: 'never' as never }), option('ledger')),
      ),
    ).toThrow(/undo_class must be easy, costly or cannot/);
    const out = scoreDecision(root, id, {
      ...scoreFile(
        option('inline', {}, { undo_class: 'cannot' }),
        option('ledger', {}, { undo_class: 'easy' }),
      ),
      assumptions: ['The file stays small'],
      sensitive_flags: ['touches the payment table'],
      touches: ['src/billing/charge.ts'],
    });
    expect(out.rated).toBe(true);
    const packet = packetOf(id);
    expect(packet.assumptions).toEqual(['The file stays small']);
    expect(packet.undo_class?.rule).toMatch(/stated/);
    expect(scoreOutcomeFor(packet).sensitive).toBe(true);
    expect(() => scoreDecision(root, id, { ...good(), assumptions: 'no' })).toThrow();
  });

  it('refuses a rating for a fixed question, and marks a question as not rated by hand', () => {
    const fixed = open('Where do results live rating e?', 'authoring.override');
    expect(() => scoreDecision(root, fixed, good())).toThrow(/gets no stars/);
    expect(() => markQuestionNotRated(root, fixed, 'x')).toThrow(/gets no stars/);
    expect(() => scoreDecision(root, 'D-01J0000000000000000000000Z', good())).toThrow(/not found/);
    expect(() => markQuestionNotRated(root, 'D-01J0000000000000000000000Z', 'x')).toThrow(
      /not found/,
    );
    const id = open('Where do results live rating f?');
    expect(markQuestionNotRated(root, id, '  ')).toMatchObject({
      rated: false,
      not_rated: 'no reason given',
    });
  });

  it('refuses a second rating when nothing is below 4 or the retries are spent', () => {
    const id = open('Where do results live rating g?');
    rateFirst(root, id, good());
    expect(() => scoreDecision(root, id, good())).toThrow(/cannot be rated now/);
    const spent = open('Where do results live rating h?');
    rateFirst(root, spent, scoreFile(option('inline', WEAK as never), option('ledger')));
    for (let index = 1; index <= 3; index += 1) {
      process.env.SE_AGENT_ID = 'improver-1';
      improveDecision(
        root,
        spent,
        improvementFor(
          root,
          spent,
          scoreFile(option('inline', WEAK as never), option('ledger')),
          `t${index}`,
        ),
      );
      process.env.SE_AGENT_ID = 'rater-1';
      scoreDecision(root, spent, scoreFile(option('inline', WEAK as never), option('ledger')));
    }
    delete process.env.SE_AGENT_ID;
    expect(() => scoreDecision(root, spent, good())).toThrow(/cannot be rated now/);
  });

  it('records a solo retry, and a missing id on either side, as not independent', () => {
    const id = open('Where do results live rating i?');
    rateFirst(root, id, scoreFile(option('inline', WEAK as never), option('ledger')));
    improveDecision(
      root,
      id,
      improvementFor(root, id, scoreFile(option('inline', WEAK as never), option('ledger')), 'a'),
      { solo: true, agentId: 'raiser' },
    );
    process.env.SE_AGENT_ID = 'raiser';
    scoreDecision(root, id, scoreFile(option('inline', WEAK as never), option('ledger')));
    const retries = packetOf(id).retries!;
    expect(retries.independence?.independent).toBe(false);
    expect(retries.independence?.reasons.join(' ')).toMatch(/no second agent/);
    delete process.env.SE_AGENT_ID;
    improveDecision(
      root,
      id,
      improvementFor(root, id, scoreFile(option('inline', WEAK as never), option('ledger')), 'b'),
    );
    scoreDecision(root, id, scoreFile(option('inline', WEAK as never), option('ledger')));
    expect(packetOf(id).retries!.independence?.reasons.join(' ')).toMatch(/agent id was missing/);
  });
});

describe('AC-2 the scoring helpers read every shape of lens', () => {
  const rated = scoreOption(
    [
      ...allLenses({ 5: { answers: ['no', 'no', 'yes', 'yes', 'yes'] } }).filter(
        (entry) => entry.lens !== 4,
      ),
      lensRating(4, 'all-yes', { applicable: false }),
    ],
    'yes',
  );

  it('labels a lens that does not apply and ignores it when taking the stars', () => {
    const skipped = rated.lenses.find((entry) => entry.lens === 4)!;
    expect(lensLabel(skipped)).not.toMatch(/\//);
    expect(lensLabel(rated.lenses[0])).toMatch(/\d\/5/);
    expect(recomputedStars(rated)).toBe(rated.stars);
    expect(scoresMatchAnswers(rated)).toBe(true);
    expect(weakestLens(rated)?.lens).toBe(5);
    expect(weakestPointText(rated)).toMatch(/misses/);
  });

  it('reports a score that does not match its answers, and an option with nothing rated', () => {
    const tampered: OptionScore = {
      ...rated,
      lenses: rated.lenses.map((entry) => (entry.lens === 5 ? { ...entry, score: 5 } : entry)),
    };
    expect(scoresMatchAnswers(tampered)).toBe(false);
    const unknownLens: OptionScore = {
      ...rated,
      lenses: [{ ...rated.lenses[0], lens: 99 }],
    };
    expect(scoresMatchAnswers(unknownLens)).toBe(false);
    const wrongNa: OptionScore = {
      ...rated,
      lenses: rated.lenses.map((entry) => (entry.lens === 4 ? { ...entry, score: 3 } : entry)),
    };
    expect(scoresMatchAnswers(wrongNa)).toBe(false);
    const empty: OptionScore = { ...rated, lenses: [] };
    expect(recomputedStars(empty)).toBeNull();
    expect(weakestPointText(empty)).toBe('Not rated.');
  });
});
