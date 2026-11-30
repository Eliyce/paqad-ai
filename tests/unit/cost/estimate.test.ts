import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  actualLine,
  computeEstimate,
  defaultUsdPerToken,
  estimateAtFirstStage,
  estimateLine,
  estimateLines,
  estimatePath,
  readChangeActual,
  readEstimate,
  weightedQuantile,
  writeEstimate,
} from '@/cost/estimate.js';
import { exportFeatureBundle } from '@/feature-evidence/export.js';
import { estimateRecordLines } from '@/feature-evidence/report.js';
import { writeHudSnapshot } from '@/hud/snapshot.js';
import { ESTIMATE_MAX_BUNDLES, ESTIMATE_MIN_HISTORY } from '@/cost/estimate-defaults.js';
import { PRICE_TABLE_DATE, messageUsd } from '@/cost/prices.js';
import { recordMarkedStage } from '@/stage-evidence/live-writer.js';

import { cleanupScopeFixtures, openChangeHere } from '../hud/scope-fixtures.js';
import { writePastBundle, writePastBundles } from './estimate.fixture.js';

const clock = () => 0;
const temps: string[] = [];
function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'paqad-estimate-'));
  temps.push(root);
  return root;
}
afterEach(() => {
  while (temps.length > 0) rmSync(temps.pop()!, { recursive: true, force: true });
  cleanupScopeFixtures();
});

describe('estimate from history (EST-1, EST-2, EST-3)', () => {
  it('AC-43: a project with no past change gets the shipped defaults, labelled', () => {
    const estimate = computeEstimate(tempRoot(), { clock });
    expect(estimate.basis).toMatchObject({ kind: 'defaults', reason: 'no-history', count: 0 });
    expect(estimate.basis.line).toBe("based on paqad's defaults; no history here yet");
    expect(estimate.stages.map((stage) => stage.stage)).toEqual([
      'planning',
      'specification',
      'development',
      'review',
      'checks',
      'documentation_sync',
    ]);
    expect(estimate.total.low.wall_ms).toBeLessThan(estimate.total.high.wall_ms);
    expect(estimate.price_table).toBe(PRICE_TABLE_DATE);
    expect(estimate.currency).toBe('USD');
  });

  it('AC-43: 4 past full-lane changes are below the minimum of 5, so defaults are used and said', () => {
    const root = tempRoot();
    writePastBundles(root, 4);
    const estimate = computeEstimate(root, { clock });
    expect(ESTIMATE_MIN_HISTORY).toBe(5);
    expect(estimate.basis).toMatchObject({ kind: 'defaults', reason: 'too-few', count: 4 });
    expect(estimate.basis.line).toBe(
      "based on paqad's defaults; only 4 past full-lane changes here yet",
    );
  });

  it('AC-43: 5 past full-lane changes give a history estimate in plain words', () => {
    const root = tempRoot();
    writePastBundles(root, 5);
    const estimate = computeEstimate(root, { clock });
    expect(estimate.basis).toMatchObject({ kind: 'history', count: 5 });
    expect(estimate.basis.line).toBe('based on 5 past full-lane changes in this project');
    expect(estimate.total.low.wall_ms).toBe(60 * 60_000);
    expect(estimate.total.low.tokens).toBe(6_000_000);
    const development = estimate.stages.find((stage) => stage.stage === 'development')!;
    expect(development.low.wall_ms).toBe(10 * 60_000);
    expect(development.low.tokens).toBe(1_000_000);
  });

  it('AC-43: many past changes give a low-to-high range per stage and in total', () => {
    const root = tempRoot();
    for (let index = 1; index <= 12; index += 1) {
      writePastBundle(root, {
        index,
        stageMinutes: { planning: 5 * index, development: 10 * index },
        tokens: 1_000_000 * index,
      });
    }
    const estimate = computeEstimate(root, { clock });
    expect(estimate.basis.count).toBe(12);
    expect(estimate.total.low.wall_ms).toBeLessThan(estimate.total.high.wall_ms);
    expect(estimate.total.low.tokens).toBeLessThan(estimate.total.high.tokens);
    expect(estimate.total.low.usd).toBeLessThan(estimate.total.high.usd);
    const planning = estimate.stages.find((stage) => stage.stage === 'planning')!;
    expect(planning.low.wall_ms).toBeLessThan(planning.high.wall_ms);
    const review = estimate.stages.find((stage) => stage.stage === 'review')!;
    expect(review.low.wall_ms).toBeGreaterThan(0);
  });

  it('AC-43: a past change with missing token or time data is skipped, not counted as zero', () => {
    const root = tempRoot();
    writePastBundles(root, 4);
    writePastBundle(root, { index: 5, tokens: null });
    writePastBundle(root, { index: 6, stageMinutes: {} });
    writePastBundle(root, { index: 7, tokens: 0 });
    const few = computeEstimate(root, { clock });
    expect(few.basis).toMatchObject({ kind: 'defaults', count: 4 });
    writePastBundle(root, { index: 8 });
    const enough = computeEstimate(root, { clock });
    expect(enough.basis).toMatchObject({ kind: 'history', count: 5 });
    expect(enough.total.low.tokens).toBe(6_000_000);
  });

  it('EST-2: counts only closed bundles on the same lane', () => {
    const root = tempRoot();
    writePastBundles(root, 4);
    writePastBundle(root, { index: 5, closed: false });
    writePastBundle(root, { index: 6, lane: 'fast' });
    expect(computeEstimate(root, { clock }).basis.count).toBe(4);
    expect(computeEstimate(root, { lane: 'fast', clock }).basis).toMatchObject({
      kind: 'defaults',
      count: 1,
    });
  });

  it('EST-2: weights past changes by size when the size is known', () => {
    const root = tempRoot();
    for (let index = 1; index <= 6; index += 1) {
      const small = index <= 3;
      writePastBundle(root, {
        index,
        tokens: small ? 2_000_000 : 20_000_000,
        files: small ? ['a.ts'] : Array.from({ length: 40 }, (_, n) => `f${n}.ts`),
      });
    }
    const small = computeEstimate(root, { size: 1, clock });
    const large = computeEstimate(root, { size: 40, clock });
    expect(small.total.high.tokens).toBeLessThan(large.total.high.tokens);
    expect(
      weightedQuantile(
        [
          { value: 1, weight: 1 },
          { value: 9, weight: 3 },
        ],
        0.25,
      ),
    ).toBe(1);
    expect(
      weightedQuantile(
        [
          { value: 1, weight: 1 },
          { value: 9, weight: 3 },
        ],
        0.5,
      ),
    ).toBe(9);
  });

  it('EST-8: reads at most the newest 50 closed full-lane bundles', () => {
    const root = tempRoot();
    writePastBundles(root, ESTIMATE_MAX_BUNDLES + 5);
    expect(computeEstimate(root, { clock }).basis.count).toBe(ESTIMATE_MAX_BUNDLES);
  });

  it('EST-8: money uses the price table in src/cost/prices.ts', () => {
    const root = tempRoot();
    writePastBundles(root, 5);
    const estimate = computeEstimate(root, { clock });
    const usage = {
      input: 0,
      output: 0,
      cache_read: 6_000_000,
      cache_write: 0,
      cache_write_5m: 0,
      cache_write_1h: 0,
      total: 6_000_000,
    };
    expect(estimate.total.low.usd).toBeCloseTo(messageUsd(usage, 'claude-opus-5-5')!, 2);
    expect(defaultUsdPerToken()).toBeGreaterThan(0);
  });

  it('EST-8: past the time budget it falls back to the shipped defaults and says so', () => {
    const root = tempRoot();
    writePastBundles(root, 8);
    let now = 0;
    const estimate = computeEstimate(root, {
      clock: () => {
        now += 200;
        return now;
      },
    });
    expect(estimate.basis).toMatchObject({ kind: 'defaults', reason: 'too-slow' });
    expect(estimate.basis.line).toBe(
      "based on paqad's defaults; this project's history took too long to read",
    );
  });

  it('AC-50: with transcripts present, no transcript file is opened', () => {
    const root = tempRoot();
    for (let index = 1; index <= 6; index += 1) {
      writePastBundle(root, { index, transcripts: true });
    }
    const opened: string[] = [];
    const estimate = computeEstimate(root, {
      clock,
      readText: (path) => {
        opened.push(path);
        try {
          return readFileSync(path, 'utf8');
        } catch {
          return null;
        }
      },
    });
    expect(estimate.basis.count).toBe(6);
    expect(opened.length).toBeGreaterThan(0);
    for (const path of opened) {
      expect(path).not.toMatch(/transcript/);
      expect(path).toMatch(/(stage-evidence\.jsonl|cost\.json|feature\.json)$/);
    }
  });
});

describe('the estimate sentence (EST-3, AC-44, AC-45)', () => {
  it('AC-44: reads Estimate: about X to Y h, $A to $B, based on N past full-lane changes, with to and never a dash', () => {
    const root = tempRoot();
    for (let index = 1; index <= 12; index += 1) {
      writePastBundle(root, {
        index,
        stageMinutes: { planning: 60, development: 60 + index * 10 },
        tokens: 2_000_000 + index * 200_000,
      });
    }
    const estimate = computeEstimate(root, { clock });
    const lines = estimateLines(estimate);
    expect(lines[1]).toMatch(
      /^Estimate: about [\d.]+ to [\d.]+ h · \$[\d.]+ to \$[\d.]+ · based on 12 past full-lane changes$/,
    );
    expect(lines[0]).toMatch(/· [\d.]+M to [\d.]+M tokens ·/);
    for (const line of lines) expect(line).not.toMatch(/ - |–|—/);
  });

  it('AC-44: the defaults line names its basis in plain words', () => {
    expect(estimateLines(computeEstimate(tempRoot(), { clock }))).toMatchInlineSnapshot(`
      [
        "Estimate: about 1 to 4 h · 7.6M to 28.7M tokens · $11 to $42 · based on paqad's defaults; no history here yet",
        "Estimate: about 1 to 4 h · $11 to $42 · based on paqad's defaults; no history here yet",
        "Estimate: about 1 to 4 h · $11 to $42 · paqad defaults",
        "Est. 1 to 4 h · $11 to $42 · paqad defaults",
      ]
    `);
  });

  it('AC-45: when narrow it drops the token range first, then shortens the basis, never removing it', () => {
    const estimate = computeEstimate(tempRoot(), { clock });
    const wide = estimateLine(estimate, 200);
    expect(wide).toContain('tokens');
    const noTokens = estimateLine(estimate, 90);
    expect(noTokens).not.toContain('tokens');
    expect(noTokens).toContain("based on paqad's defaults");
    for (const columns of [44, 53]) {
      const narrow = estimateLine(estimate, columns);
      expect([...narrow].length).toBeLessThanOrEqual(columns);
      expect(narrow).toContain('paqad defaults');
    }
    const root = tempRoot();
    writePastBundles(root, 12);
    expect(estimateLine(computeEstimate(root, { clock }), 44)).toContain('12 past changes');
  });
});

describe('estimate.json at the first stage of a full lane (EST-4, EST-7)', () => {
  it('AC-47: a full lane writes estimate.json when its first stage begins, without waiting or asking', () => {
    const root = tempRoot();
    const dir = openChangeHere(root, 'ses-est', 'EST-1 full change', 'full');
    const started = Date.now();
    const result = recordMarkedStage(root, {
      sessionId: 'ses-est',
      sessionSource: 'env',
      stage: 'planning',
      phase: 'start',
      now: () => new Date(started),
    });
    expect(result).toEqual({ ok: true });
    expect(Date.now() - started).toBeLessThan(5_000);
    const doc = readEstimate(root, dir);
    expect(doc?.doc_type).toBe('paqad.estimate');
    expect(doc?.schema_version).toBe(1);
    expect(doc?.basis.line).toBe("based on paqad's defaults; no history here yet");
    const first = readFileSync(estimatePath(root, dir), 'utf8');
    recordMarkedStage(root, { sessionId: 'ses-est', stage: 'planning', phase: 'end' });
    recordMarkedStage(root, { sessionId: 'ses-est', stage: 'specification', phase: 'start' });
    expect(readFileSync(estimatePath(root, dir), 'utf8')).toBe(first);
  });

  it('AC-47: a fast lane writes no estimate, and a failing estimate never fails the stage', () => {
    const root = tempRoot();
    const dir = openChangeHere(root, 'ses-fast', 'EST-2 fast change', 'fast');
    expect(
      recordMarkedStage(root, { sessionId: 'ses-fast', stage: 'planning', phase: 'start' }),
    ).toEqual({ ok: true });
    expect(existsSync(estimatePath(root, dir))).toBe(false);
    expect(estimateAtFirstStage(join(root, 'missing'), dir)).toBeNull();
  });
});

describe('estimate beside the actual figures (EST-4, EST-5)', () => {
  it('AC-48: a closed change record shows the estimate and the actual time, tokens and money in the band wording', () => {
    const root = tempRoot();
    const dir = writePastBundle(root, { index: 1, tokens: 3_000_000 });
    const estimate = computeEstimate(root, { lane: 'fast', clock });
    writeEstimate(root, dir, estimate, 'ses-record');
    const bundle = exportFeatureBundle(root, dir, '2026-11-30T00:00:00.000Z');
    const lines = estimateRecordLines(bundle)!;
    expect(lines[0]).toBe(estimateLine(estimate));
    expect(lines[0]).toBe(estimateLines(estimate)[0]);
    expect(lines[1]).toBe('Actual: 1 h · 3M tokens · $0.60');
    const actual = readChangeActual(root, dir);
    expect(actual).toEqual({ wall_ms: 3_600_000, tokens: 3_000_000, usd: expect.any(Number) });
    expect(actualLine({ wall_ms: null, tokens: null, usd: null })).toBe(
      'Actual: time not recorded · tokens not recorded · money not priced',
    );
  });

  it('EST-4: the snapshot carries only the total range and the basis line', () => {
    const root = tempRoot();
    const dir = openChangeHere(root, 'ses-snap', 'EST-3 snapshot change', 'full');
    const startedAt = new Date();
    recordMarkedStage(root, {
      sessionId: 'ses-snap',
      stage: 'planning',
      phase: 'start',
      now: () => startedAt,
    });
    const snapshot = writeHudSnapshot(root, 'ses-snap').snapshot;
    const doc = readEstimate(root, dir)!;
    expect(snapshot.estimate).toEqual({
      total: doc.total,
      basis_line: doc.basis.line,
      lines: estimateLines(doc),
    });
  });
});
