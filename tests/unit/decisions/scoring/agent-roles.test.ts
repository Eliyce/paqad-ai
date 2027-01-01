import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createPendingDecision, readPendingContractPacket } from '@/decisions/authoring.js';
import { adjudicate } from '@/decisions/scoring/adjudicate.js';
import { autoEligibility, recordAutoAtStart } from '@/decisions/scoring/auto.js';
import { improveDecision } from '@/decisions/scoring/improve.js';
import { scoreDecision } from '@/decisions/scoring/score-check.js';

import {
  asAgent,
  improveThenRate,
  improvementFor,
  option,
  rateFirst,
  scoreFile,
} from './fixtures.js';

const CHANGE = 'change-roles';
const WEAK = {
  5: { answers: ['no', 'no', 'yes', 'yes', 'yes'] as const, short: 'Adds a model call' },
};
const NO_FLIPS = { adjudicator: { agent: 'paqad-adjudicator' }, flips: [] };

describe('each rating step is done by a different agent with a proven id', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'paqad-roles-'));
    mkdirSync(join(root, '.paqad/configs'), { recursive: true });
    writeFileSync(join(root, 'package.json'), '{\n  "name": "x"\n}\n');
    writeFileSync(join(root, '.paqad/configs/decisions.yaml'), 'schema_version: 1\nauto: true\n');
    recordAutoAtStart(root, CHANGE);
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
    delete process.env.SE_AGENT_ID;
  });

  const open = () =>
    createPendingDecision(root, {
      category: 'architecture-path',
      title: 'Where should the tea list live?',
      context: 'Two places fit.',
      options: [
        { option_key: 'inline', label: 'In the menu file' },
        { option_key: 'ledger', label: 'In the stock list' },
      ],
      change: CHANGE,
      scored: true,
    }).id;
  const weak = () => scoreFile(option('inline', WEAK as never), option('ledger'));
  const strong = () => scoreFile(option('inline'), option('ledger'));
  const packetOf = (id: string) => readPendingContractPacket(root, id)!;

  it('AC-4 treats an id the start hook did not record as missing in every role', () => {
    const id = open();
    process.env.SE_AGENT_ID = 'typed-by-hand';
    scoreDecision(root, id, weak());
    expect(packetOf(id).score_check?.rated_by).toBeUndefined();
    improveDecision(root, id, improvementFor(root, id, weak(), 'v1'));
    expect(packetOf(id).improvement?.agent).toBeUndefined();
    process.env.SE_AGENT_ID = 'typed-too';
    scoreDecision(root, id, strong());
    process.env.SE_AGENT_ID = 'typed-last';
    adjudicate(root, id, NO_FLIPS);
    expect(packetOf(id).adjudication?.agent_id).toBeUndefined();
    expect(packetOf(id).retries!.independence!.reasons).toHaveLength(3);
  });

  it('AC-5 refuses the agent that raised the question as its rater and its improver', () => {
    const id = asAgent(root, 'raiser', open);
    expect(() => rateFirst(root, id, weak(), 'raiser')).toThrow(/A different agent has to rate/);
    rateFirst(root, id, weak());
    expect(() => improveThenRate(root, id, weak(), 'v1', { improver: 'raiser' })).toThrow(
      /A different agent has to improve/,
    );
  });

  it('AC-5 keeps every agent id after retries and refuses each in another role', () => {
    const id = open();
    rateFirst(root, id, weak());
    asAgent(root, 'judge-1', () => adjudicate(root, id, NO_FLIPS));
    expect(() => improveThenRate(root, id, weak(), 'v1', { improver: 'first-rater' })).toThrow(
      /A different agent has to improve/,
    );
    expect(() => improveThenRate(root, id, weak(), 'v1', { improver: 'judge-1' })).toThrow(
      /A different agent has to improve/,
    );
    improveThenRate(root, id, strong(), 'v1');
    expect(packetOf(id).retries).toMatchObject({
      raters: ['first-rater', 'rater-1'],
      improvers: ['improver-1'],
      adjudicators: ['judge-1'],
    });
    for (const agent of ['first-rater', 'improver-1']) {
      expect(() => asAgent(root, agent, () => adjudicate(root, id, NO_FLIPS))).toThrow(
        /raised, improved or rated/,
      );
    }
  });

  it('AC-6 names the last check when its agent had no id', () => {
    const id = open();
    rateFirst(root, id, strong());
    adjudicate(root, id, NO_FLIPS);
    const verdict = autoEligibility(root, packetOf(id));
    expect(verdict.eligible).toBe(false);
    expect(verdict.reason).toMatch(/last check had no agent id/);
  });

  it('AC-9 a rating with an id after a proven improvement clears the missing first id', () => {
    const id = open();
    rateFirst(root, id, weak(), null);
    expect(packetOf(id).retries!.independence!.independent).toBe(false);
    improveThenRate(root, id, strong(), 'v1');
    expect(packetOf(id).retries!.count).toBe(1);
    expect(packetOf(id).retries!.independence).toEqual({ independent: true, reasons: [] });
  });

  it('AC-9 an improvement without an id still leaves the question with a person', () => {
    const id = open();
    rateFirst(root, id, weak());
    improveThenRate(root, id, strong(), 'v1', { improver: null });
    expect(packetOf(id).retries!.independence!.reasons.join(' ')).toMatch(/for an improvement/);
  });
});
