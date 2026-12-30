import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createPendingDecision } from '@/decisions/authoring.js';
import { assessorBatches, retryBrief } from '@/decisions/scoring/retry-brief.js';
import { scoreDecision } from '@/decisions/scoring/score-check.js';
import { buildQuestionRound } from '@/spec-pipeline/round.js';
import { openFeatureChange } from '@/feature-evidence/stage-ledger.js';
import { featureChangeKey } from '@/feature-evidence/paths.js';

import { improveThenRate, option, scoreFile } from './fixtures.js';

const WEAK = {
  5: { answers: ['no', 'no', 'yes', 'yes', 'yes'] as const, short: 'Adds a model call' },
};

describe('AC-7 the assessor brief and the round listing', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'paqad-retry-brief-'));
    writeFileSync(join(root, 'package.json'), '{\n  "name": "x"\n}\n');
  });

  afterEach(() => rmSync(root, { recursive: true, force: true }));

  function open(title: string, change?: string): string {
    return createPendingDecision(root, {
      category: 'architecture-path',
      title,
      context: 'Pick where review results are kept.',
      options: [
        { option_key: 'inline', label: 'In the review file' },
        { option_key: 'ledger', label: 'In the ledger' },
      ],
      scored: true,
      ...(change ? { change } : {}),
    }).id;
  }

  it('refuses a brief before the first rating and when nothing is below the bar', () => {
    const id = open('First question here?');
    expect(() => retryBrief(root, id)).toThrow(/no first rating yet/);
    scoreDecision(root, id, scoreFile(option('inline'), option('ledger')));
    expect(() => retryBrief(root, id)).toThrow(/no retry starts/);
  });

  it('prints the question, every option, its lens reasons and the history', () => {
    const id = open('Second question here?');
    scoreDecision(root, id, scoreFile(option('inline', WEAK as never), option('ledger')));
    const brief = retryBrief(root, id);
    expect(brief.question).toBe('Second question here?');
    expect(brief.retry_number).toBe(1);
    expect(brief.retries_left).toBe(3);
    expect(brief.below_the_bar).toEqual(['inline']);
    expect(brief.options).toHaveLength(2);
    expect(brief.options.find((entry) => entry.option_key === 'inline')!.lenses).toHaveLength(12);
    expect(brief.history).toHaveLength(1);
    expect(brief.how.join(' ')).toContain('Building is free and code is a cost');

    improveThenRate(root, id, scoreFile(option('inline', WEAK as never), option('ledger')), 'cut');
    const second = retryBrief(root, id);
    expect(second.retry_number).toBe(2);
    expect(second.history).toHaveLength(2);
    expect(second.history[1].changed).toMatchObject({ inline: 'Changed in cut' });
    expect(second.how.join(' ')).toContain('Never answer a check');
  });

  it('refuses a brief once the three retries are used', () => {
    const id = open('Third question here?');
    scoreDecision(root, id, scoreFile(option('inline', WEAK as never), option('ledger')));
    for (let index = 1; index <= 3; index += 1) {
      improveThenRate(
        root,
        id,
        scoreFile(option('inline', WEAK as never), option('ledger')),
        `try ${index}`,
      );
    }
    expect(() => retryBrief(root, id)).toThrow(/used its 3 retries/);
  });

  it('groups up to 4 questions per agent in the spec round, and says which agent is next', () => {
    expect(assessorBatches(['a', 'b', 'c', 'd', 'e'])).toEqual([['a', 'b', 'c', 'd'], ['e']]);
    const dir = openFeatureChange(root, 'ses-round', { adapter: 'claude-code', title: 'T' });
    const change = featureChangeKey(dir);
    const ids = Array.from({ length: 5 }, (_, index) => open(`Round question ${index}?`, change));
    for (const id of ids) {
      scoreDecision(root, id, scoreFile(option('inline', WEAK as never), option('ledger')));
    }
    const unrated = open('Unrated question?', change);
    const round = buildQuestionRound(root, dir);
    expect(round.improver_batches.map((batch) => batch.length)).toEqual([4, 1]);
    expect(round.assessor_batches.map((batch) => batch.length)).toEqual([1]);
    expect(round.packets.find((entry) => entry.id === unrated)?.needs_rating).toBe(true);
    expect(round.packets.find((entry) => entry.id === unrated)?.next_agent).toBe('assessor');
    expect(round.packets.find((entry) => entry.id === ids[0])?.needs_improver).toBe(true);
    expect(round.packets.find((entry) => entry.id === ids[0])?.next_agent).toBe('improver');
    expect(round.packets.find((entry) => entry.id === ids[0])?.next).toContain('paqad-improver');
  });
});
