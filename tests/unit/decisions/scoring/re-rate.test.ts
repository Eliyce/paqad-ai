import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createPendingDecision, readPendingContractPacket } from '@/decisions/authoring.js';
import { adjudicate } from '@/decisions/scoring/adjudicate.js';
import { recordAutoAtStart } from '@/decisions/scoring/auto.js';
import { rateBrief } from '@/decisions/scoring/rate-brief.js';

import { improveThenRate, option, rateFirst, scoreFile } from './fixtures.js';

const WEAK = {
  5: { answers: ['no', 'no', 'yes', 'yes', 'yes'] as const, short: 'Adds a model call' },
};
const NO_FLIPS = { adjudicator: { agent: 'paqad-adjudicator' }, flips: [] };

describe('one new blind rating when the saved one has no agent id', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'paqad-again-'));
    mkdirSync(join(root, '.paqad/configs'), { recursive: true });
    writeFileSync(join(root, 'package.json'), '{\n  "name": "x"\n}\n');
    setAuto(true);
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
    delete process.env.SE_AGENT_ID;
  });

  function setAuto(on: boolean): void {
    writeFileSync(join(root, '.paqad/configs/decisions.yaml'), `schema_version: 1\nauto: ${on}\n`);
    recordAutoAtStart(root, `change-${on}`);
  }

  const open = (category = 'architecture-path', change = 'change-true') =>
    createPendingDecision(root, {
      category,
      title: 'Where should the seat plan live?',
      context: 'Two places fit.',
      options: [
        { option_key: 'inline', label: 'In the event file' },
        { option_key: 'ledger', label: 'In the venue file' },
      ],
      change,
      scored: true,
    }).id;
  const weak = () => scoreFile(option('inline', WEAK as never), option('ledger'));
  const strong = () => scoreFile(option('inline'), option('ledger'));
  const packetOf = (id: string) => readPendingContractPacket(root, id)!;

  it('AC-7 accepts it once, keeps used retries and marks the old round as replaced', () => {
    const id = open();
    rateFirst(root, id, weak());
    improveThenRate(root, id, weak(), 'v1', { rater: null });
    adjudicate(root, id, NO_FLIPS, { agentId: 'judge-1' });
    expect(rateBrief(root, id).options).toHaveLength(2);
    rateFirst(root, id, strong(), 'fresh');
    const packet = packetOf(id);
    expect(packet.retries!.count).toBe(1);
    expect(packet.scores!.inline.stars).toBe(3);
    expect(packet.retries!.rounds.map((entry) => [entry.round, entry.replaced])).toEqual([
      [0, undefined],
      [1, true],
      [1, undefined],
    ]);
    expect(packet.retries!.rounds[2].held).toEqual([{ option_key: 'inline', lens: 5 }]);
    expect(packet.adjudication).toBeUndefined();
    expect(packet.retries!.independence).toEqual({ independent: true, reasons: [] });
    improveThenRate(root, id, weak(), 'v2', { rater: null });
    expect(() => rateFirst(root, id, weak(), 'fresh-2')).toThrow(/cannot be rated now/);
  });

  it('AC-8 refuses a rater without an id three times and then leaves it to a person', () => {
    const id = open();
    rateFirst(root, id, weak(), null);
    const before = packetOf(id);
    for (let index = 0; index < 2; index += 1) {
      expect(() => rateFirst(root, id, strong(), null)).toThrow(/Start a new paqad-assessor/);
    }
    expect(() => rateFirst(root, id, strong(), null)).toThrow(/a person answers it/);
    expect(packetOf(id).scores).toEqual(before.scores);
    expect(packetOf(id).retries!.count).toBe(0);
    expect(() => rateFirst(root, id, strong(), 'fresh')).toThrow(/cannot be rated now/);
  });

  it('AC-8 refuses a rater that took part before, and a rating that already has an id', () => {
    const id = open();
    rateFirst(root, id, weak());
    improveThenRate(root, id, weak(), 'v1', { rater: null });
    expect(() => rateFirst(root, id, strong(), 'first-rater')).toThrow(/A different agent/);
    expect(() => rateFirst(root, id, strong(), 'improver-1')).toThrow(/A different agent/);
    expect(packetOf(id).scores!.inline.stars).toBe(3);
    const proven = open();
    rateFirst(root, proven, weak());
    expect(() => rateFirst(root, proven, strong(), 'fresh')).toThrow(/cannot be rated now/);
  });

  it('AC-7 AC-11 allows no new rating for a sensitive question or with auto off', () => {
    const sensitive = open('quality.ratchet_exception');
    setAuto(false);
    const off = open('architecture-path', 'change-false');
    setAuto(true);
    for (const id of [sensitive, off]) {
      rateFirst(root, id, strong(), null);
      expect(() => rateFirst(root, id, strong(), 'fresh')).toThrow(/cannot be rated now/);
      expect(() => rateBrief(root, id)).toThrow(/nothing waiting/);
    }
  });
});
