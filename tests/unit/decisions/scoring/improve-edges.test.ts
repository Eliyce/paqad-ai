import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createPendingDecision } from '@/decisions/authoring.js';
import { adjudicate } from '@/decisions/scoring/adjudicate.js';
import { improveDecision } from '@/decisions/scoring/improve.js';
import { resultingOptions } from '@/decisions/scoring/improvement.js';
import { withPacketLock } from '@/decisions/scoring/packet-lock.js';
import { rateBrief } from '@/decisions/scoring/rate-brief.js';
import { retryBrief } from '@/decisions/scoring/retry-brief.js';

import { improveThenRate, option, rateFirst, scoreFile } from './fixtures.js';

const WEAK = {
  5: { answers: ['no', 'no', 'yes', 'yes', 'yes'] as const, short: 'Adds a model call' },
};

describe('AC-7 AC-8 the improve and brief steps refuse what they cannot take', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'paqad-improve-edges-'));
    mkdirSync(join(root, '.paqad/configs'), { recursive: true });
    writeFileSync(join(root, 'package.json'), '{\n  "name": "x"\n}\n');
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  function open(title: string, category = 'architecture-path'): string {
    return createPendingDecision(root, {
      category,
      title,
      context: 'Pick where review results are kept.',
      options: [
        { option_key: 'inline', label: 'In the review file' },
        { option_key: 'ledger', label: 'In the ledger' },
        { option_key: 'queue', label: 'In a queue' },
      ],
      change: 'change-edges',
      scored: true,
    }).id;
  }

  const weak = () => scoreFile(option('inline', WEAK as never), option('ledger'), option('queue'));

  function rated(title: string): string {
    const id = open(title);
    rateFirst(root, id, weak());
    return id;
  }

  const labelled = (key: string, extra: Record<string, unknown> = {}) => ({
    option_key: key,
    label: `Label ${key}`,
    ...extra,
  });

  it('refuses an improvement for a missing question or one with no first rating', () => {
    expect(() => improveDecision(root, 'D-01J0000000000000000000000Z', { options: [] })).toThrow(
      /not found/,
    );
    const unrated = open('Where do results live edges a?');
    expect(() => improveDecision(root, unrated, { options: [] })).toThrow(/no first rating/);
  });

  it('refuses a file of the wrong shape', () => {
    const id = rated('Where do results live edges b?');
    const attempt = (file: unknown) => improveDecision(root, id, file, { agentId: 'imp' });
    expect(() => attempt('text')).toThrow(/must be an object/);
    expect(() => attempt(null)).toThrow(/must be an object/);
    expect(() => attempt({ options: [], replaced: 'no' })).toThrow(/replaced must be a list/);
    expect(() => attempt({ options: ['text'] })).toThrow(/must be an object/);
    expect(() => attempt({ options: [{ label: 'x' }] })).toThrow(/no option_key/);
    expect(() => attempt({ options: [labelled('inline'), labelled('inline')] })).toThrow(
      /listed twice/,
    );
    expect(() =>
      attempt({ options: [labelled('inline'), labelled('ledger')], replaced: [null] }),
    ).toThrow(/not an option/);
    expect(() =>
      attempt({
        options: [labelled('inline'), labelled('ledger')],
        replaced: [{ option_key: 'inline', why: 'x' }],
      }),
    ).toThrow(/both improved and replaced/);
    expect(() => attempt({ options: [labelled('inline')] })).not.toThrow();
  });

  it('refuses an improvement that leaves too few or too many options', () => {
    const id = rated('Where do results live edges c?');
    expect(() =>
      improveDecision(root, id, {
        options: [],
        replaced: [
          { option_key: 'inline', why: 'dropped' },
          { option_key: 'ledger', why: 'dropped' },
        ],
      }),
    ).toThrow(/keeps 2 to 5 options/);
    const extra = ['a', 'b', 'c', 'd'].map((key) => labelled(key));
    expect(() => improveDecision(root, id, { options: extra })).toThrow(/keeps 2 to 5 options/);
  });

  it('shows the options an improvement keeps, replaces and adds', () => {
    const id = rated('Where do results live edges d?');
    improveDecision(root, id, {
      options: [
        labelled('inline', { description: 'Now keeps one copy', changed: 'one copy' }),
        labelled('fresh', { description: 'A new way' }),
      ],
      replaced: [{ option_key: 'ledger', why: 'merged into inline' }],
    });
    const brief = rateBrief(root, id);
    expect(brief.options.map((entry) => entry.option_key)).toEqual(['fresh', 'inline', 'queue']);
    const unchanged = resultingOptions(
      [{ option_key: 'a', label: 'A', one_line_preview: 'same' }],
      {
        status: 'waiting',
        options: [{ option_key: 'a', label: 'a', description: 'same ' }],
        replaced: [],
        at: 'now',
      },
    );
    expect(unchanged[0].changed).toBe(false);
  });

  it('refuses a brief for a missing, fixed or finished question', () => {
    expect(() => rateBrief(root, 'D-01J0000000000000000000000Z')).toThrow(/not found/);
    expect(() => retryBrief(root, 'D-01J0000000000000000000000Z')).toThrow(/not found/);
    const fixed = open('Where do results live edges e?', 'authoring.override');
    expect(() => rateBrief(root, fixed)).toThrow(/fixed question/);
    const unrated = open('Where do results live edges f?');
    expect(() => retryBrief(root, unrated)).toThrow(/no first rating/);
    const fine = open('Where do results live edges g?');
    rateFirst(root, fine, scoreFile(option('inline'), option('ledger'), option('queue')));
    expect(() => retryBrief(root, fine)).toThrow(/no retry starts/);
    const spent = rated('Where do results live edges h?');
    for (let index = 1; index <= 3; index += 1)
      improveThenRate(root, spent, weak(), `try ${index}`);
    expect(() => retryBrief(root, spent)).toThrow(/used its 3 retries/);
  });

  it('prints the history and replaced options in the improver brief', () => {
    const id = rated('Where do results live edges i?');
    improveThenRate(
      root,
      id,
      scoreFile(option('inline', WEAK as never), option('ledger')),
      'first',
    );
    const brief = retryBrief(root, id);
    expect(brief.history).toHaveLength(2);
    expect(brief.replaced.map((entry) => entry.option_key)).toEqual(['queue']);
  });

  it('takes over a lock left behind long ago, and refuses a lock that is held', () => {
    const id = 'D-01J0000000000000000000000Z';
    const lock = join(root, '.paqad/tmp/decision-locks', `${id}.lock`);
    mkdirSync(lock, { recursive: true });
    const old = new Date(Date.now() - 120_000);
    utimesSync(lock, old, old);
    expect(withPacketLock(root, id, () => 'taken')).toBe('taken');
    mkdirSync(lock, { recursive: true });
    expect(() => withPacketLock(root, id, () => 'never', 60)).toThrow(/Another writer holds/);
  });

  it('refuses an adjudication file of the wrong shape or with a forbidden key', () => {
    const id = rated('Where do results live edges j?');
    const judge = { agentId: 'judge' };
    const run = (raw: unknown) => adjudicate(root, id, raw, judge);
    expect(() => run('text')).toThrow(/must be an object/);
    expect(() => run({ flips: [] })).toThrow(/adjudicator agent/);
    expect(() => run({ adjudicator: { agent: 'j' } })).toThrow(/flips list/);
    expect(() => run({ adjudicator: { agent: 'j' }, flips: [], pick: 'inline' })).toThrow(
      /not allowed/,
    );
    expect(() =>
      run({ adjudicator: { agent: 'j' }, flips: [{ option_key: 'zzz', lens: 1, check: '1.1' }] }),
    ).toThrow(/is not rated/);
    expect(() =>
      run({
        adjudicator: { agent: 'j' },
        flips: [{ option_key: 'inline', lens: 99, check: '99.1' }],
      }),
    ).toThrow(/lens 99|does not exist|not a check/);
    expect(() =>
      run({
        adjudicator: { agent: 'j' },
        flips: [{ option_key: 'inline', lens: 1, check: '2.1' }],
      }),
    ).toThrow(/not a check of lens 1/);
    expect(() =>
      run({
        adjudicator: { agent: 'j' },
        flips: [{ option_key: 'ledger', lens: 1, check: '1.1', why: ' ' }],
      }),
    ).toThrow(/needs a reason/);
    expect(() =>
      run({
        adjudicator: { agent: 'j' },
        flips: [{ option_key: 'inline', lens: 5, check: '5.1', why: 'x' }],
      }),
    ).toThrow(/nothing to lower/);
    expect(() => adjudicate(root, 'D-01J0000000000000000000000Z', {}, judge)).toThrow(/not found/);
  });

  it('strikes a yes once and refuses a second strike of the same check', () => {
    const id = rated('Where do results live edges k?');
    const strike = { option_key: 'ledger', lens: 1, check: '1.2', why: 'It does not hold' };
    const outcome = adjudicate(
      root,
      id,
      { adjudicator: { agent: 'j', model: 'opus' }, flips: [strike] },
      { agentId: 'judge' },
    );
    expect(outcome.flips).toBe(1);
    const again = rated('Where do results live edges l?');
    expect(() =>
      adjudicate(
        root,
        again,
        { adjudicator: { agent: 'j' }, flips: [strike, strike] },
        { agentId: 'judge' },
      ),
    ).toThrow(/struck twice/);
  });
});
