import { describe, expect, it } from 'vitest';

import { evaluateSensitive, mergeFlags, sensitiveRowsFor } from '@/decisions/scoring/sensitive.js';
import { scoreOption } from '@/decisions/scoring/score.js';
import type { PacketScores } from '@/decisions/scoring/types.js';

import { allLenses } from './fixtures.js';

function scores(overrides: Parameters<typeof allLenses>[0] = {}): PacketScores {
  return { a: scoreOption(allLenses(overrides as never), 'yes') };
}

describe('AC-19 the sensitive table is one function', () => {
  it.each([
    ['authoring.agent_permission', 'agent-power'],
    ['authoring.override', 'agent-power'],
    ['authoring.risky_script', 'agent-power'],
    ['analytics.pii_consent', 'personal-data'],
    ['quality.ratchet_exception', 'quality-bar'],
    ['delivery.ci_red', 'quality-bar'],
    ['rules.proposal', 'quality-bar'],
  ])('flags category %s as %s', (category, row) => {
    expect(sensitiveRowsFor({ category })).toEqual([row]);
  });

  it('leaves architecture-path and spec.change alone on their own', () => {
    expect(sensitiveRowsFor({ category: 'architecture-path' })).toEqual([]);
    expect(sensitiveRowsFor({ category: 'spec.change' })).toEqual([]);
  });

  it('flags sensitive code paths and ignores ordinary ones', () => {
    expect(sensitiveRowsFor({ category: 'x', paths: ['src/payments/a.ts'] })).toEqual([
      'sensitive-code',
    ]);
    expect(sensitiveRowsFor({ category: 'x', paths: ['src/readme.ts'] })).toEqual([]);
  });

  it('flags what cannot be undone from the plan flags or the undo class', () => {
    for (const flag of ['data-migration', 'schema-change', 'breaking-change']) {
      expect(sensitiveRowsFor({ category: 'x', planFlags: [flag] })).toEqual(['cannot-undo']);
    }
    expect(sensitiveRowsFor({ category: 'x', planFlags: ['rename'] })).toEqual([]);
    expect(sensitiveRowsFor({ category: 'x', undoClass: 'cannot' })).toEqual(['cannot-undo']);
    expect(sensitiveRowsFor({ category: 'x', undoClass: 'costly' })).toEqual([]);
  });

  it('flags spending money when check 4.1 or 12.4 is not a yes on the picked option', () => {
    const paid = scores({ 4: { answers: ['no', 'yes', 'yes', 'yes', 'yes'] } });
    expect(sensitiveRowsFor({ category: 'x', scores: paid, pickedKey: 'a' })).toEqual([
      'spends-money',
    ]);
    const licence = scores({ 12: { answers: ['yes', 'yes', 'yes', 'unknown', 'yes'] } });
    expect(sensitiveRowsFor({ category: 'x', scores: licence, pickedKey: 'a' })).toContain(
      'spends-money',
    );
    expect(sensitiveRowsFor({ category: 'x', scores: scores(), pickedKey: 'a' })).toEqual([]);
    expect(sensitiveRowsFor({ category: 'x', scores: paid })).toEqual([]);
  });

  it('flags a weakened security or privacy only when every option fails a must check', () => {
    const failing = scores({ 8: { answers: ['no', 'yes', 'yes', 'yes', 'yes'] } });
    expect(sensitiveRowsFor({ category: 'x', scores: failing })).toEqual(['weakens-security']);
    const mixed: PacketScores = { ...failing, b: scores().a };
    expect(sensitiveRowsFor({ category: 'x', scores: mixed })).toEqual([]);
    const privacy = scores({ 12: { answers: ['unknown', 'yes', 'yes', 'yes', 'yes'] } });
    expect(sensitiveRowsFor({ category: 'x', scores: privacy })).toEqual(['weakens-security']);
    const ordinary = scores({ 2: { answers: ['no', 'no', 'no', 'no', 'no'] } });
    expect(sensitiveRowsFor({ category: 'x', scores: ordinary })).toEqual([]);
  });

  it('flags a question an expert, the Chief or the Adjudicator flagged', () => {
    expect(sensitiveRowsFor({ category: 'x', flags: ['expert: touches billing'] })).toEqual([
      'flagged',
    ]);
  });
});

describe('a flag can be raised by an agent and never cleared', () => {
  it('keeps every earlier flag and row when a later evaluation finds none', () => {
    const raised = evaluateSensitive({ category: 'x', flags: ['chief: looks risky'] });
    expect(raised).toEqual({ sensitive: true, rows: ['flagged'], flags: ['chief: looks risky'] });
    const later = evaluateSensitive({ category: 'x', flags: [] }, raised);
    expect(later.sensitive).toBe(true);
    expect(later.flags).toEqual(['chief: looks risky']);
    expect(later.rows).toEqual(['flagged']);
  });

  it('adds new flags beside the old ones and ignores blanks', () => {
    expect(mergeFlags(['a'], ['b', ' ', 'a'])).toEqual(['a', 'b']);
  });

  it('is not sensitive with nothing matched', () => {
    expect(evaluateSensitive({ category: 'architecture-path' })).toEqual({
      sensitive: false,
      rows: [],
      flags: [],
    });
  });
});
