import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  actualLine,
  basisLine,
  changeActual,
  computeEstimate,
  estimateAtFirstStage,
  estimateLine,
  estimatePath,
  readEstimate,
  weightedQuantile,
  writeEstimate,
} from '@/cost/estimate.js';

import { bundleDir, ulidAt } from './estimate.fixture.js';

type Row = Record<string, unknown>;

interface Bundle {
  rows: Row[] | string;
  feature?: unknown;
  cost?: unknown;
}

const temps: string[] = [];
afterEach(() => {
  while (temps.length > 0) rmSync(temps.pop()!, { recursive: true, force: true });
});

const T0 = Date.parse('2026-10-01T09:00:00.000Z');
const at = (minutes: number) => new Date(T0 + minutes * 60_000).toISOString();
const clock = () => 0;

function goodRows(): Row[] {
  return [
    { kind: 'open', recorded_at: at(0) },
    { kind: 'stage_start', stage: 'planning', recorded_at: at(0) },
    { kind: 'stage_end', stage: 'planning', recorded_at: at(10), files: ['a.ts'] },
    { kind: 'stage_start', stage: 'development', recorded_at: at(10) },
    { kind: 'stage_end', stage: 'development', recorded_at: at(30), files: ['a.ts', 'b.ts'] },
    { kind: 'close', recorded_at: at(30) },
  ];
}

function goodCost(): Row {
  return {
    tokens: { total: 1_000_000 },
    by_model: [
      {
        model: 'claude-sonnet-4-5',
        tokens: { input: 600_000, output: 400_000, cache_read: 0, cache_write: 0 },
      },
    ],
    by_stage: [
      { stage: 'planning', tokens: { total: 400_000 } },
      { stage: 'development', tokens: { total: 600_000 } },
    ],
  };
}

function project(bundles: Bundle[]) {
  const root = mkdtempSync(join(tmpdir(), 'paqad-estimate-edge-'));
  temps.push(root);
  const files = new Map<string, string>();
  bundles.forEach((bundle, index) => {
    const dir = join(root, '.paqad/ledger/feature-evidence', bundleDir(index + 1));
    mkdirSync(dir, { recursive: true });
    const text = (value: unknown) => (typeof value === 'string' ? value : JSON.stringify(value));
    files.set(
      join(dir, 'stage-evidence.jsonl'),
      typeof bundle.rows === 'string'
        ? bundle.rows
        : bundle.rows
            .map((row) => JSON.stringify({ change: ulidAt(index + 1), ...row }))
            .join('\n'),
    );
    if (bundle.feature !== undefined) files.set(join(dir, 'feature.json'), text(bundle.feature));
    if (bundle.cost !== undefined) files.set(join(dir, 'cost.json'), text(bundle.cost));
  });
  const readText = (path: string) =>
    files.get(path.replaceAll('\\', '/')) ?? files.get(path) ?? null;
  return { root, readText };
}

const FULL = { lane: 'full' };

describe('estimate history read tolerantly (EST-2, EST-8)', () => {
  it('EST-2: broken lines, odd rows and a lane read from the open row still count a change', () => {
    const rows = goodRows();
    const text = [
      JSON.stringify(rows[0]),
      '',
      'not json',
      '[1, 2]',
      '5',
      ...rows.slice(1).map((row) => JSON.stringify(row)),
    ].join('\n');
    const { root, readText } = project(
      Array.from({ length: 5 }, (_, index) => ({
        rows: index === 0 ? text : goodRows(),
        feature: index === 1 ? '{broken' : index === 2 ? { lane: 'none' } : FULL,
        cost: goodCost(),
      })).map((bundle, index) =>
        index === 1 || index === 2
          ? {
              ...bundle,
              rows: [{ kind: 'open', lane: 'full', recorded_at: at(0) }, ...goodRows().slice(1)],
            }
          : bundle,
      ),
    );
    const estimate = computeEstimate(root, { readText, clock });
    expect(estimate.basis).toMatchObject({ kind: 'history', count: 5 });
  });

  it('EST-2: rows with no time, a bad time, an end with no start, a zero span and ends out of order are left out of the stage times', () => {
    const rows: Row[] = [
      { kind: 'open', recorded_at: at(0) },
      { kind: 'stage_start', stage: 'planning' },
      { kind: 'stage_start', stage: 'planning', recorded_at: 'not a time' },
      { kind: 'stage_end', stage: 'review', recorded_at: at(5) },
      { kind: 'stage_start', stage: 'planning', recorded_at: at(0) },
      { kind: 'stage_end', stage: 'planning', recorded_at: at(20), files: 'a.ts' },
      { kind: 'stage_start', stage: 'development', recorded_at: at(5) },
      { kind: 'stage_end', stage: 'development', recorded_at: at(5), files: [7, 'b.ts'] },
      { kind: 'stage_start', stage: 'checks', recorded_at: at(1) },
      { kind: 'stage_end', stage: 'checks', recorded_at: at(10) },
      { kind: 'stage_start', ts: at(0) },
      { kind: 'close', recorded_at: at(20) },
    ];
    const { root, readText } = project(
      Array.from({ length: 5 }, () => ({ rows, feature: FULL, cost: goodCost() })),
    );
    const estimate = computeEstimate(root, { readText, size: 1, clock });
    expect(estimate.basis).toMatchObject({ kind: 'history', count: 5 });
    expect(estimate.total.low.wall_ms).toBe(20 * 60_000);
    const planning = estimate.stages.find((stage) => stage.stage === 'planning')!;
    expect(planning.low.wall_ms).toBe(20 * 60_000);
  });

  it('EST-8: cost lines with unknown models, partial or zero tokens, and stage lines with no tokens fall back sensibly', () => {
    const cost = {
      tokens: { total: 1_000_000 },
      by_model: [
        'not a line',
        { model: 7 },
        { model: 'no-such-model', tokens: { input: 10 } },
        { model: 'claude-sonnet-4-5', tokens: { input: 0 } },
        { model: 'claude-sonnet-4-5' },
      ],
      by_stage: [
        'not a line',
        { stage: 'planning' },
        { stage: 'development', tokens: { total: 0 } },
        { stage: 7, tokens: { total: 5 } },
      ],
    };
    const { root, readText } = project(
      Array.from({ length: 5 }, () => ({ rows: goodRows(), feature: FULL, cost })),
    );
    const estimate = computeEstimate(root, { readText, clock });
    expect(estimate.basis).toMatchObject({ kind: 'history', count: 5 });
    expect(estimate.total.low.usd).toBeGreaterThan(0);
  });

  it('EST-2: a change with no cost, no token total, no stage times or only starts is not counted', () => {
    const starts: Row[] = [
      { kind: 'open', recorded_at: at(0) },
      { kind: 'stage_start', stage: 'planning', recorded_at: at(0) },
      { kind: 'close', recorded_at: at(1) },
    ];
    const { root, readText } = project([
      { rows: goodRows(), feature: FULL },
      { rows: goodRows(), feature: FULL, cost: { tokens: {} } },
      { rows: goodRows(), feature: FULL, cost: { by_stage: 'none', tokens: { total: 5 } } },
      { rows: starts, feature: FULL, cost: goodCost() },
      { rows: goodRows(), feature: FULL, cost: goodCost() },
    ]);
    const estimate = computeEstimate(root, { readText, clock });
    expect(estimate.basis).toMatchObject({ kind: 'defaults', reason: 'too-few', count: 2 });
  });
});

describe('estimate wording and records at their edges (EST-4, EST-6, AC-48)', () => {
  it('EST-6: quantiles of nothing are zero and a quantile past one is the largest value', () => {
    expect(weightedQuantile([], 0.5)).toBe(0);
    expect(weightedQuantile([{ value: 3, weight: 1 }], 1.5)).toBe(3);
  });

  it('AC-44: one past change is singular, and a line too wide for any form keeps the shortest', () => {
    expect(basisLine({ kind: 'history', reason: 'history', count: 1 }, 'full')).toBe(
      'based on 1 past full-lane change in this project',
    );
    const estimate = computeEstimate(project([]).root, { clock });
    expect(estimateLine(estimate, 5)).toMatch(/^Est\. /u);
  });

  it('EST-8: a history that cannot be read at all gives the defaults', () => {
    const { root } = project([{ rows: goodRows(), feature: FULL, cost: goodCost() }]);
    const estimate = computeEstimate(root, {
      clock,
      readText: () => {
        throw new Error('disk gone');
      },
    });
    expect(estimate.basis).toMatchObject({ kind: 'defaults', reason: 'no-history' });
  });

  it('AC-48: the actual of a short change is in minutes, and no tokens means no money', () => {
    expect(actualLine({ wall_ms: 5 * 60_000, tokens: null, usd: null })).toBe(
      'Actual: 5 min · tokens not recorded · money not priced',
    );
    expect(changeActual(goodRows(), { tokens: { total: 0 } })).toMatchObject({
      tokens: null,
      usd: null,
    });
    expect(changeActual(goodRows(), null)).toMatchObject({ tokens: null, usd: null });
  });

  it('AC-47: the estimate is written once, read back only when whole, and not after a stage ended', () => {
    const { root } = project([]);
    const dir = bundleDir(1);
    const bundle = join(root, '.paqad/ledger/feature-evidence', dir);
    mkdirSync(bundle, { recursive: true });
    writeFileSync(join(bundle, 'feature.json'), JSON.stringify(FULL));
    writeFileSync(
      join(bundle, 'stage-evidence.jsonl'),
      goodRows()
        .map((row) => JSON.stringify(row))
        .join('\n'),
    );
    expect(estimateAtFirstStage(root, dir, null, { clock })).toBeNull();
    const estimate = computeEstimate(root, { clock });
    expect(writeEstimate(root, dir, estimate)).toBe(estimatePath(root, dir));
    expect(writeEstimate(root, dir, estimate)).toBeNull();
    expect(readEstimate(root, dir)).not.toBeNull();
    writeFileSync(
      estimatePath(root, dir),
      JSON.stringify({ doc_type: 'paqad.estimate', basis: { line: 'x' } }),
    );
    expect(readEstimate(root, dir)).toBeNull();
  });
});
