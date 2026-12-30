import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createPendingDecision, readPendingContractPacket } from '@/decisions/authoring.js';
import {
  buildQuestionBlock,
  earlierCheckBlock,
  readEarlierAnswers,
  suggestEarlierAnswer,
  type StoredPendingPacket,
} from '@/decisions/earlier-answers.js';
import { scoreOption } from '@/decisions/scoring/score.js';

import { allLenses } from './scoring/fixtures.js';

const strong = () => scoreOption(allLenses(), 'yes');
const weak = () =>
  scoreOption(
    allLenses({ 5: { answers: ['no', 'no', 'yes', 'yes', 'yes'], short: 'Slow' } }),
    'yes',
  );

function packet(extra: Partial<StoredPendingPacket> = {}): StoredPendingPacket {
  return {
    id: 'D-01J000000000000000000000A1',
    category: 'architecture-path',
    title: 'Where do results live?',
    options: [
      { option_key: 'a', label: 'In the review file' },
      { option_key: 'b', label: 'In the ledger' },
    ],
    ...extra,
  };
}

describe('AC-1 AC-3 the question block in each shape a packet can have', () => {
  it('adds the header, card and table of a rated question, and its not-rated line when unrated', () => {
    const rated = buildQuestionBlock(
      'D-1',
      packet({ recommendation: 'b', scores: { a: weak(), b: strong() } } as never),
      { displayName: 'Ada' },
    );
    expect(rated.header).toMatch(/rated these/);
    expect(rated.card).toBeDefined();
    expect(rated.table).toBeDefined();
    expect(rated.options[0].label).toMatch(/Recommended by Ada/);
    expect(rated.options[0].line).toBeDefined();
    const notRated = buildQuestionBlock(
      'D-1',
      packet({ score_check: { status: 'done', not_rated: 'it failed', lens_version: '1' } }),
    );
    expect(notRated.not_rated).toMatch(/Not rated: it failed/);
    expect(notRated.header).toBeUndefined();
  });

  it('shows a fixed question with its note only under auto, and the older question field', () => {
    const fixed = packet({ fixed: true, recommendation: 'a', title: undefined, question: 'Old?' });
    const auto = buildQuestionBlock('D-1', fixed, { auto: true });
    expect(auto.question).toBe('Old?');
    expect(auto.note).toMatch(/Fixed rule/);
    expect(auto.options[0].label).toMatch(/recommended/);
    expect(buildQuestionBlock('D-1', fixed).note).toBeUndefined();
    const bare = buildQuestionBlock('D-1', packet({ title: undefined, question: undefined }));
    expect(bare.question).toBe('');
  });

  it('lists the options not shown when a packet with no id has too many', () => {
    const many = packet({
      id: undefined,
      options: ['a', 'b', 'c', 'd', 'e', 'f'].map((key) => ({ option_key: key, label: key })),
    });
    const block = buildQuestionBlock('D-1', many);
    expect(block.options).toHaveLength(4);
    expect(block.not_shown).toHaveLength(2);
    expect(buildQuestionBlock('D-1', packet({ id: undefined })).not_shown).toBeUndefined();
  });
});

describe('AC-24 the earlier-answer steps refuse what was not offered', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'paqad-earlier-edges-'));
    mkdirSync(join(root, '.paqad/decisions/pending'), { recursive: true });
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  function opened(title: string, check: Record<string, unknown>): string {
    const { id } = createPendingDecision(root, {
      category: 'architecture-path',
      title,
      context: 'Pick where review results are kept.',
      options: [
        { option_key: 'inline', label: 'In the review file' },
        { option_key: 'ledger', label: 'In the ledger' },
      ],
    });
    const path = join(root, '.paqad/decisions/pending', `${id}.json`);
    const stored = readPendingContractPacket(root, id)!;
    writeFileSync(path, JSON.stringify({ ...stored, earlier_check: check }));
    return id;
  }

  it('reports candidates that can no longer be read, and none at all', () => {
    const block = earlierCheckBlock(root, 'D-1', {
      status: 'required',
      candidates: ['D-01J000000000000000000000ZZ'],
    });
    expect(block.candidates).toEqual([]);
    expect(block.missing).toEqual(['D-01J000000000000000000000ZZ']);
    const none = earlierCheckBlock(root, 'D-1', { status: 'required' });
    expect(none.missing).toBeUndefined();
  });

  it('refuses to read too many, or ones that were never offered', () => {
    const id = opened('Where do results live earlier a?', {
      status: 'required',
      candidates: ['D-01J000000000000000000000A9'],
    });
    const six = ['1', '2', '3', '4', '5', '6'].map((n) => `D-01J00000000000000000000000${n}`);
    expect(() => readEarlierAnswers(root, id, six)).toThrow(/at most 5/);
    expect(() => readEarlierAnswers(root, id, ['D-01J000000000000000000000B1'])).toThrow(
      /was not offered/,
    );
    const out = readEarlierAnswers(root, id, ['D-01J000000000000000000000A9']);
    expect(out.missing).toEqual(['D-01J000000000000000000000A9']);
  });

  it('refuses a suggestion that was not offered or cannot be read', () => {
    const listed = opened('Where do results live earlier b?', {
      status: 'required',
      candidates: ['D-01J000000000000000000000A9'],
      listed_by: 'titles',
    });
    expect(() =>
      suggestEarlierAnswer(root, listed, {
        earlier: 'D-01J000000000000000000000B1',
        option: 'inline',
        reason: 'It matches',
      }),
    ).toThrow(/was not offered for/);
    const plain = opened('Which badge colour should the footer use here?', {
      status: 'required',
      candidates: ['D-01J000000000000000000000A9'],
    });
    expect(() =>
      suggestEarlierAnswer(root, plain, {
        earlier: 'D-01J000000000000000000000B1',
        option: 'inline',
        reason: 'It matches',
      }),
    ).toThrow(/Offered: D-01J000000000000000000000A9/);
    expect(() =>
      suggestEarlierAnswer(root, plain, {
        earlier: 'D-01J000000000000000000000A9',
        option: 'inline',
        reason: 'It matches',
      }),
    ).toThrow(/can no longer be read/);
  });
});
