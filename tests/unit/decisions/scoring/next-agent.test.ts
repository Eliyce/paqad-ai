import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createPendingDecision, readPendingContractPacket } from '@/decisions/authoring.js';
import { takeAutoPick } from '@/decisions/scoring/auto-pick.js';
import { recordAutoAtStart } from '@/decisions/scoring/auto.js';
import { improveDecision } from '@/decisions/scoring/improve.js';
import { nextAgentFor, needsAssessor, needsImprover } from '@/decisions/scoring/retry-brief.js';
import { firstRound, nextRound, retryStatus } from '@/decisions/scoring/retries.js';
import { scoreOption } from '@/decisions/scoring/score.js';

import { allLenses, improvementFor, option, rateFirst, scoreFile } from './fixtures.js';

const WEAK = {
  5: { answers: ['no', 'no', 'yes', 'yes', 'yes'] as const, short: 'Adds a model call' },
};

describe('AC-7 AC-8 the next agent is named from the packet alone', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'paqad-next-agent-'));
    mkdirSync(join(root, '.paqad/configs'), { recursive: true });
    writeFileSync(join(root, 'package.json'), '{\n  "name": "x"\n}\n');
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
    delete process.env.SE_AGENT_ID;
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
      change: 'change-next',
      scored: true,
      ...extra,
    }).id;
  }

  const packetOf = (id: string) => readPendingContractPacket(root, id)!;
  const weak = () => scoreFile(option('inline', WEAK as never), option('ledger'));

  it('walks from the assessor to the improver and back to the assessor', () => {
    const id = open('Where do results live next a?');
    expect(nextAgentFor(packetOf(id))).toBe('assessor');
    expect(needsAssessor(packetOf(id))).toBe(true);
    rateFirst(root, id, weak());
    expect(nextAgentFor(packetOf(id))).toBe('improver');
    expect(needsImprover(packetOf(id))).toBe(true);
    improveDecision(root, id, improvementFor(root, id, weak(), 'v1'), { agentId: 'imp' });
    expect(nextAgentFor(packetOf(id))).toBe('assessor');
  });

  it('names no agent for a fixed, a not-rated or a finished question', () => {
    const fixed = open('Where do results live next b?', {
      fixed: true,
      recommendation: 'inline',
      scored: false,
    });
    expect(nextAgentFor(packetOf(fixed))).toBeNull();
    const unscored = open('Where do results live next c?', { scored: false });
    expect(nextAgentFor(packetOf(unscored))).toBeNull();
    const done = open('Where do results live next d?');
    rateFirst(root, done, scoreFile(option('inline'), option('ledger')));
    expect(nextAgentFor(packetOf(done))).toBeNull();
    expect(needsImprover(packetOf(done))).toBe(false);
    const notRated = open('Where do results live next e?');
    rateFirst(root, notRated, weak());
    const packet = packetOf(notRated);
    packet.score_check = { status: 'done', not_rated: 'x', lens_version: '1' };
    expect(nextAgentFor(packet)).toBeNull();
  });

  it('refuses to take a pick for a question that is missing or not eligible', () => {
    writeFileSync(join(root, '.paqad/configs/decisions.yaml'), 'schema_version: 1\nauto: true\n');
    recordAutoAtStart(root, 'change-next');
    expect(takeAutoPick(root, 'D-01J0000000000000000000000Z')).toMatchObject({
      taken: false,
      reason: expect.stringMatching(/not waiting/),
    });
    const id = open('Where do results live next f?');
    rateFirst(root, id, weak());
    const result = takeAutoPick(root, id);
    expect(result.taken).toBe(false);
    const fixed = open('Where do results live next g?', {
      fixed: true,
      recommendation: 'inline',
      scored: false,
    });
    expect(takeAutoPick(root, fixed)).toMatchObject({ taken: true, chosen: 'inline' });
  });

  it('reads a retry status with no rating at all', () => {
    expect(retryStatus(undefined, undefined)).toMatchObject({
      needsRetry: false,
      retriesUsed: 0,
      belowBar: [],
    });
  });

  it('holds nothing when the new rating has a lens the old one lacked or one that does not apply', () => {
    const old = scoreOption(
      allLenses({ 5: { answers: ['no', 'no', 'yes', 'yes', 'yes'] } }),
      'yes',
    );
    const trimmed = { ...old, lenses: old.lenses.filter((lens) => lens.lens !== 5) };
    const first = firstRound({ a: trimmed, b: old });
    const next = nextRound(first.scores, first.retries, {
      scores: { a: scoreOption(allLenses(), 'yes'), b: old },
      changedKeys: new Set(),
      changed: {},
      replaced: [],
      labelOf: (key) => key,
    });
    expect(next.scores.a.stars).toBe(5);
    expect(next.retries.rounds[1].held).toBeUndefined();
  });
});
