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
import { autoEligibility, recordAutoAtStart } from '@/decisions/scoring/auto.js';
import { improveDecision } from '@/decisions/scoring/improve.js';
import { withPacketLock } from '@/decisions/scoring/packet-lock.js';
import { rateBrief } from '@/decisions/scoring/rate-brief.js';
import { scoreDecision } from '@/decisions/scoring/score-check.js';

import { improveThenRate, improvementFor, option, rateFirst, scoreFile } from './fixtures.js';

const WEAK = {
  5: { answers: ['no', 'no', 'yes', 'yes', 'yes'] as const, short: 'Adds a model call' },
};
const CHANGE = 'change-improve-1';
const HIDDEN_KEYS = [
  'stars',
  'star',
  'scores',
  'score',
  'missed',
  'history',
  'retry_number',
  'retries',
  'changed',
  'recommendation',
  'recommendation_text',
  'quality_notes',
  'trade_off',
  'bar',
];

function keysOf(node: unknown, found: Set<string> = new Set()): Set<string> {
  if (Array.isArray(node)) node.forEach((item) => keysOf(item, found));
  else if (typeof node === 'object' && node !== null) {
    for (const [key, item] of Object.entries(node)) {
      found.add(key);
      keysOf(item, found);
    }
  }
  return found;
}

function shapeOf(node: unknown): unknown {
  if (Array.isArray(node)) return node.length === 0 ? [] : [shapeOf(node[0])];
  if (typeof node === 'object' && node !== null) {
    return Object.fromEntries(Object.entries(node).map(([key, item]) => [key, shapeOf(item)]));
  }
  return typeof node;
}

describe('AC-7 AC-8 AC-9 a retry is an improver, then a different fresh rater', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'paqad-improve-'));
    mkdirSync(join(root, '.paqad/configs'), { recursive: true });
    writeFileSync(join(root, 'package.json'), '{\n  "name": "x"\n}\n');
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
    delete process.env.SE_AGENT_ID;
    delete process.env.PAQAD_AUTO_DECISIONS;
  });

  function open(title: string, extra: Record<string, unknown> = {}): string {
    return createPendingDecision(root, {
      category: 'architecture-path',
      title,
      context: 'Pick where review results are kept.',
      options: [
        { option_key: 'inline', label: 'In the review file' },
        { option_key: 'ledger', label: 'In the ledger' },
      ],
      change: CHANGE,
      scored: true,
      ...extra,
    }).id;
  }

  const weak = () => scoreFile(option('inline', WEAK as never), option('ledger'));
  const strong = () => scoreFile(option('inline'), option('ledger'));
  const packetOf = (id: string) => readPendingContractPacket(root, id)!;

  function asAgent<T>(id: string, action: () => T): T {
    process.env.SE_AGENT_ID = id;
    try {
      return action();
    } finally {
      delete process.env.SE_AGENT_ID;
    }
  }

  it('FR-90 the rate brief hides stars, scores, history, retries, changes and the bar, in one shape every time', () => {
    const id = open('Where do results live a?');
    const shapes: unknown[] = [];
    const check = () => {
      const brief = rateBrief(root, id);
      const keys = keysOf(brief);
      for (const hidden of HIDDEN_KEYS) expect(keys.has(hidden), hidden).toBe(false);
      const printed = JSON.stringify({
        question: brief.question,
        context: brief.context,
        options: brief.options,
        how: brief.how,
      }).toLowerCase();
      for (const word of ['stars', 'retry', 'history', 'recommend', 'trade_off', 'the bar']) {
        expect(printed, word).not.toContain(word);
      }
      expect(brief.lenses).toHaveLength(12);
      expect(brief.file_format).toBeDefined();
      expect(brief.options.map((entry) => entry.option_key)).toEqual(
        [...brief.options.map((entry) => entry.option_key)].sort(),
      );
      shapes.push(shapeOf(brief));
    };
    check();
    rateFirst(root, id, weak());
    for (let index = 1; index <= 3; index += 1) {
      asAgent('improver-1', () =>
        improveDecision(root, id, improvementFor(root, id, weak(), `try ${index}`)),
      );
      check();
      asAgent('rater-1', () => scoreDecision(root, id, weak()));
    }
    for (const shape of shapes) expect(shape).toEqual(shapes[0]);
    expect(shapes).toHaveLength(4);
  });

  it('the file format puts evidence and reason before the answers', () => {
    const id = open('Where do results live b?');
    const lens = (
      rateBrief(root, id).file_format.options as { lenses: Record<string, unknown>[] }[]
    )[0].lenses[0];
    const order = Object.keys(lens);
    expect(order.indexOf('evidence')).toBeLessThan(order.indexOf('answers'));
    expect(order.indexOf('reason')).toBeLessThan(order.indexOf('answers'));
  });

  it('refuses a rate brief for a rated question with nothing waiting', () => {
    const id = open('Where do results live c?');
    rateFirst(root, id, weak());
    expect(() => rateBrief(root, id)).toThrow(/nothing waiting to be rated/);
  });

  it('FR-89 improve changes no score and no count, and improve plus rate is one retry', () => {
    const id = open('Where do results live d?');
    rateFirst(root, id, weak());
    const before = packetOf(id);
    asAgent('improver-1', () => improveDecision(root, id, improvementFor(root, id, weak(), 'v1')));
    const waiting = packetOf(id);
    expect(waiting.scores).toEqual(before.scores);
    expect(waiting.retries!.count).toBe(0);
    expect(waiting.recommendation).toBe(before.recommendation);
    expect(waiting.improvement).toMatchObject({ status: 'waiting', agent: 'improver-1' });
    const out = asAgent('rater-1', () => scoreDecision(root, id, weak()));
    expect(out.retry?.retriesUsed).toBe(1);
    const after = packetOf(id);
    expect(after.improvement).toBeUndefined();
    expect(after.retries!.independence).toEqual({ independent: true, reasons: [] });
    expect(after.retries!.improvers).toEqual(['improver-1']);
    expect(after.retries!.raters).toEqual(['rater-1']);
    expect(after.options.find((entry) => entry.option_key === 'inline')!.one_line_preview).toBe(
      'Variant v1',
    );
  });

  it('the third retry works and a fourth improvement is refused', () => {
    const id = open('Where do results live e?');
    rateFirst(root, id, weak());
    for (let index = 1; index <= 3; index += 1) improveThenRate(root, id, weak(), `try ${index}`);
    expect(packetOf(id).retries!.count).toBe(3);
    expect(() =>
      asAgent('improver-1', () => improveDecision(root, id, improvementFor(root, id, weak(), 'x'))),
    ).toThrow(/fourth improvement is refused/);
  });

  it('refuses an improvement when nothing is below 4, before a first rating, or with answers in it', () => {
    const id = open('Where do results live f?');
    expect(() => improveDecision(root, id, { options: [] })).toThrow(/no first rating yet/);
    rateFirst(root, id, strong());
    expect(() =>
      asAgent('improver-1', () =>
        improveDecision(root, id, improvementFor(root, id, strong(), 'a')),
      ),
    ).toThrow(/every option at 4 stars or more/);
    const other = open('Where do results live g?');
    rateFirst(root, other, weak());
    const withAnswers = improvementFor(root, other, weak(), 'a') as { options: object[] };
    (withAnswers.options[0] as Record<string, unknown>).answers = [
      'yes',
      'yes',
      'yes',
      'yes',
      'yes',
    ];
    expect(() => improveDecision(root, other, withAnswers, { agentId: 'improver-1' })).toThrow(
      /is an answer/,
    );
    expect(packetOf(other).improvement).toBeUndefined();
  });

  it('refuses a rating from the agent that improved the options, without counting a refusal', () => {
    const id = open('Where do results live h?');
    rateFirst(root, id, weak());
    asAgent('agent-7', () => improveDecision(root, id, improvementFor(root, id, weak(), 'v1')));
    expect(() => asAgent('agent-7', () => scoreDecision(root, id, strong()))).toThrow(
      /cannot be rated by this agent/,
    );
    const packet = packetOf(id);
    expect(packet.score_check?.refusals).toBeUndefined();
    expect(packet.improvement?.status).toBe('waiting');
    expect(asAgent('agent-8', () => scoreDecision(root, id, strong())).retry?.retriesUsed).toBe(1);
  });

  it('FR-92 records a missing agent id as not independent, and auto never takes that answer', () => {
    writeFileSync(join(root, '.paqad/configs/decisions.yaml'), 'schema_version: 1\nauto: true\n');
    recordAutoAtStart(root, CHANGE);
    const proven = open('Where do results live i?');
    const unproven = open('Where do results live j?');
    for (const id of [proven, unproven]) rateFirst(root, id, weak());
    improveThenRate(root, proven, strong(), 'p');
    improveThenRate(root, unproven, strong(), 'u', { improver: null, rater: null });
    for (const id of [proven, unproven]) {
      adjudicate(
        root,
        id,
        { adjudicator: { agent: 'paqad-adjudicator' }, flips: [] },
        { agentId: 'judge' },
      );
    }
    expect(packetOf(unproven).retries!.independence!.independent).toBe(false);
    const verdict = autoEligibility(root, packetOf(unproven));
    expect(verdict.eligible).toBe(false);
    expect(verdict.reason).toMatch(/could not be proven independent/);
    expect(autoEligibility(root, packetOf(proven)).eligible).toBe(true);
  });

  it('FR-92 records a first rating with no agent id as not independent, and auto never takes it', () => {
    writeFileSync(join(root, '.paqad/configs/decisions.yaml'), 'schema_version: 1\nauto: true\n');
    recordAutoAtStart(root, CHANGE);
    const id = open('Where do results live o?');
    scoreDecision(root, id, strong());
    expect(packetOf(id).retries!.independence).toMatchObject({ independent: false });
    adjudicate(
      root,
      id,
      { adjudicator: { agent: 'paqad-adjudicator' }, flips: [] },
      { agentId: 'judge' },
    );
    const verdict = autoEligibility(root, packetOf(id));
    expect(verdict.eligible).toBe(false);
    expect(verdict.reason).toMatch(/could not be proven independent/);
  });

  it('FR-92 auto refuses an older rating that has no recorded rater', () => {
    writeFileSync(join(root, '.paqad/configs/decisions.yaml'), 'schema_version: 1\nauto: true\n');
    recordAutoAtStart(root, CHANGE);
    const id = open('Where do results live p?');
    rateFirst(root, id, strong());
    adjudicate(
      root,
      id,
      { adjudicator: { agent: 'paqad-adjudicator' }, flips: [] },
      { agentId: 'judge' },
    );
    expect(autoEligibility(root, packetOf(id)).eligible).toBe(true);
    const packet = packetOf(id);
    delete (packet.score_check as { rated_by?: string }).rated_by;
    expect(autoEligibility(root, packet)).toMatchObject({ eligible: false });
    expect(autoEligibility(root, packet).reason).toMatch(/first rating/);
  });

  it('the Adjudicator ranks tied stars by the undo class of each option', () => {
    const id = open('Where do results live q?');
    rateFirst(
      root,
      id,
      scoreFile(
        option('inline', {}, { undo_class: 'costly' }),
        option('ledger', {}, { undo_class: 'easy' }),
      ),
    );
    expect(packetOf(id).recommendation).toBe('ledger');
    const outcome = adjudicate(
      root,
      id,
      { adjudicator: { agent: 'paqad-adjudicator' }, flips: [] },
      { agentId: 'judge' },
    );
    expect(outcome.recommendation).toBe('ledger');
    expect(packetOf(id).recommendation).toBe('ledger');
    expect(packetOf(id).undo_class).toMatchObject({ class: 'easy' });
  });

  it('the Adjudicator keeps the rated order when it strikes nothing, even for an older packet', () => {
    const id = open('Where do results live s?');
    rateFirst(
      root,
      id,
      scoreFile(
        option('inline', {}, { undo_class: 'costly' }),
        option('ledger', {}, { undo_class: 'easy' }),
      ),
    );
    const packet = packetOf(id);
    delete (packet.undo_class as { by_option?: unknown }).by_option;
    writePendingContractPacket(root, packet);
    adjudicate(
      root,
      id,
      { adjudicator: { agent: 'paqad-adjudicator' }, flips: [] },
      { agentId: 'judge' },
    );
    expect(packetOf(id).recommendation).toBe('ledger');
  });

  it('refusals shown to a rater do not mention a retry or an improver', () => {
    const id = open('Where do results live r?');
    rateFirst(root, id, weak());
    const messages: string[] = [];
    const attempt = (action: () => unknown) => {
      try {
        action();
      } catch (error) {
        messages.push((error as Error).message);
      }
    };
    attempt(() => asAgent('rater-1', () => scoreDecision(root, id, weak())));
    asAgent('agent-7', () => improveDecision(root, id, improvementFor(root, id, weak(), 'v1')));
    attempt(() => asAgent('agent-7', () => scoreDecision(root, id, strong())));
    expect(messages).toHaveLength(2);
    for (const message of messages) expect(message).not.toMatch(/retry|improv|bar|stars/i);
  });

  it('FR-93 a host without subagents records the retry as not independent', () => {
    const id = open('Where do results live k?');
    rateFirst(root, id, weak());
    improveDecision(root, id, improvementFor(root, id, weak(), 'v1'), {
      agentId: 'agent-7',
      solo: true,
    });
    asAgent('agent-7', () => scoreDecision(root, id, strong()));
    expect(packetOf(id).retries!.independence).toMatchObject({ independent: false });
  });

  it('an Adjudicator with no agent id is recorded as unproven', () => {
    const id = open('Where do results live l?');
    rateFirst(root, id, weak());
    adjudicate(root, id, { adjudicator: { agent: 'paqad-adjudicator' }, flips: [] });
    expect(packetOf(id).retries!.independence!.independent).toBe(false);
  });

  it('an Adjudicator that improved the options is refused', () => {
    const id = open('Where do results live m?');
    rateFirst(root, id, weak());
    improveThenRate(root, id, weak(), 'v1');
    expect(() =>
      adjudicate(
        root,
        id,
        { adjudicator: { agent: 'paqad-adjudicator' }, flips: [] },
        { agentId: 'improver-1' },
      ),
    ).toThrow(/raised, improved or rated/);
  });

  it('two writers on one packet do not lose an improvement', () => {
    const id = open('Where do results live n?');
    rateFirst(root, id, weak());
    asAgent('improver-1', () => improveDecision(root, id, improvementFor(root, id, weak(), 'v1')));
    expect(() =>
      asAgent('improver-2', () =>
        improveDecision(root, id, improvementFor(root, id, weak(), 'v2')),
      ),
    ).toThrow(/already waiting/);
    expect(() => scoreDecision(root, id, { options: [] })).toThrow();
    expect(packetOf(id).improvement).toMatchObject({ agent: 'improver-1' });
    expect(() => withPacketLock(root, id, () => withPacketLock(root, id, () => 1, 60), 60)).toThrow(
      /Another writer holds/,
    );
    expect(packetOf(id).improvement).toMatchObject({ agent: 'improver-1' });
  });
});
