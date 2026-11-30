import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { PATHS } from '@/core/constants/paths.js';
import { openFeatureChange, readFeatureStageUnit } from '@/feature-evidence/stage-ledger.js';
import { persistLedgerSessionId } from '@/rag-ledger/session.js';
import { recordMarkedStage } from '@/stage-evidence/live-writer.js';

const control = vi.hoisted(() => ({ noFeature: false, checkpointThrows: false }));

vi.mock('@/feature-evidence/stage-ledger.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/feature-evidence/stage-ledger.js')>();
  return {
    ...real,
    currentFeature: (...args: Parameters<typeof real.currentFeature>) =>
      control.noFeature ? null : real.currentFeature(...args),
  };
});

vi.mock('@/stage-evidence/checkpoint.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/stage-evidence/checkpoint.js')>();
  return {
    ...real,
    writeCheckpoint: (...args: Parameters<typeof real.writeCheckpoint>) => {
      if (control.checkpointThrows) throw new Error('checkpoint exploded');
      return real.writeCheckpoint(...args);
    },
  };
});

const SES = 'ses-live-writer-guard';
const roots: string[] = [];

afterEach(() => {
  control.noFeature = false;
  control.checkpointThrows = false;
  while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true });
});

function project(): { root: string; dir: string } {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'paqad-live-guard-')));
  roots.push(root);
  mkdirSync(join(root, '.paqad'), { recursive: true });
  const dir = openFeatureChange(root, SES, {
    adapter: 'claude-code',
    title: 'ORD-3 guards',
    issue: 'ORD-3',
    lane: 'full',
  });
  persistLedgerSessionId(root, SES);
  return { root, dir };
}

describe('a stage end never waits on its checkpoint or estimate (RES-1, AC-21, AC-47)', () => {
  it('AC-21: a checkpoint that throws still records the stage end, with no checkpoint', () => {
    const { root, dir } = project();
    expect(recordMarkedStage(root, { sessionId: SES, stage: 'planning', phase: 'start' }).ok).toBe(
      true,
    );
    control.checkpointThrows = true;
    expect(recordMarkedStage(root, { sessionId: SES, stage: 'planning', phase: 'end' }).ok).toBe(
      true,
    );
    const end = readFeatureStageUnit(root, dir).find((row) => row.kind === 'stage_end');
    expect(end).toBeDefined();
    expect(end!.checkpoint).toBeUndefined();
  });

  it('AC-47: a stage start with no current change to estimate writes no estimate and still records', () => {
    const { root } = project();
    control.noFeature = true;
    const result = recordMarkedStage(root, { sessionId: SES, stage: 'planning', phase: 'start' });
    expect(result.ok).toBe(true);
    const bundles = readdirSync(join(root, PATHS.FEATURE_EVIDENCE_DIR)).filter(
      (name) => !name.startsWith('_'),
    );
    for (const name of bundles) {
      expect(readdirSync(join(root, PATHS.FEATURE_EVIDENCE_DIR, name))).not.toContain(
        'estimate.json',
      );
    }
  });
});
