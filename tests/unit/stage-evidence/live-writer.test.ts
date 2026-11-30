import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PATHS } from '@/core/constants/paths.js';
import {
  classifyStage,
  helperEditStage,
  recordLiveStageEdit,
  recordLiveStageEdits,
  recordMarkedStage,
} from '@/stage-evidence/live-writer.js';
import { foldRowsWithKey, openStageEvidence, startStage } from '@/stage-evidence/index.js';
import { stageIndex } from '@/stage-evidence/stages.js';
import { readFeatureRecord } from '@/feature-evidence/feature-record.js';
import {
  appendFeatureStageRow,
  currentFeature,
  readFeatureStageUnit,
} from '@/feature-evidence/stage-ledger.js';
import { featureChangeKey } from '@/feature-evidence/paths.js';
import { countingCheckpointRow, readCheckpoint } from '@/stage-evidence/checkpoint.js';
import { validateStageEvidenceRow } from '@/stage-evidence/schema.js';
import { liveStageAgents } from '@/stage-evidence/stage-agent-holds.js';
import { type SessionLedgerRow } from '@/session-ledger/ledger.js';

function clock(startMs = 1_000_000, stepMs = 1000): () => Date {
  let t = startMs - stepMs;
  return () => ((t += stepMs), new Date(t));
}

describe('classifyStage — mutated file → stage (RCA fix A)', () => {
  const cases: Array<[string, string | null]> = [
    ['src/foo.ts', 'development'],
    ['src/stage-evidence/live-writer.ts', 'development'],
    ['runtime/hooks/x.mjs', 'development'],
    ['scripts/build.ts', 'development'],
    ['tests/unit/foo.test.ts', 'checks'],
    ['src/foo.test.ts', 'checks'],
    ['src/__tests__/x.ts', 'checks'],
    ['docs/instructions/rules/x.md', 'specification'],
    ['specs/feature.md', 'specification'],
    ['docs/modules/x/summary.md', 'documentation_sync'],
    ['README.md', 'documentation_sync'],
    ['CHANGELOG.md', 'documentation_sync'],
    ['notes.md', 'documentation_sync'],
    ['.paqad/ledger/x.jsonl', null],
    ['pnpm-lock.yaml', null],
    ['package.json', null],
  ];
  for (const [path, expected] of cases) {
    it(`${path} → ${expected}`, () => {
      expect(classifyStage(path, '')).toBe(expected);
    });
  }

  it('normalises an absolute host path against the project root', () => {
    expect(classifyStage('/tmp/proj/src/a.ts', '/tmp/proj')).toBe('development');
    expect(classifyStage('/tmp/proj/tests/a.test.ts', '/tmp/proj')).toBe('checks');
  });
});

describe('recordLiveStageEdit — deterministic per-stage writer', () => {
  let root: string;
  const SES = 'ses_live';

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'paqad-live-writer-'));
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  function rows(): SessionLedgerRow[] {
    const dir = currentFeature(root, SES);
    return dir ? readFeatureStageUnit(root, dir) : [];
  }
  const kinds = (kind: string, stage?: string) =>
    rows().filter((r) => r.kind === kind && (stage ? r.stage === stage : true));

  function seedPreCode(now?: () => Date): void {
    recordMarkedStage(root, { sessionId: SES, stage: 'planning', phase: 'start', now });
    recordMarkedStage(root, { sessionId: SES, stage: 'planning', phase: 'end', now });
    recordMarkedStage(root, { sessionId: SES, stage: 'specification', phase: 'start', now });
    recordMarkedStage(root, { sessionId: SES, stage: 'specification', phase: 'end', now });
  }

  it('a code edit records NOTHING until the pre-code stages are on the ledger', () => {
    const stage = recordLiveStageEdit({
      projectRoot: root,
      sessionId: SES,
      toolName: 'Edit',
      targetPath: 'src/foo.ts',
      now: clock(),
    });
    expect(stage).toBeNull();
    expect(rows()).toHaveLength(0);
  });

  it('AC-1: opens a change and starts development with a script-stamped live-mark', () => {
    const now = clock();
    seedPreCode(now);
    const stage = recordLiveStageEdit({
      projectRoot: root,
      sessionId: SES,
      toolName: 'Edit',
      targetPath: 'src/foo.ts',
      now,
    });
    expect(stage).toBe('development');
    const start = kinds('stage_start', 'development');
    expect(start).toHaveLength(1);
    expect(start[0]?.evidence_source).toBe('live-mark');
    expect(typeof start[0]?.recorded_at).toBe('string');
  });

  it('AC-8: a test edit by the development helper stays under development and never opens checks', () => {
    const now = clock();
    seedPreCode(now);
    for (const agent of ['paqad-development', 'paqad:paqad-development']) {
      const stage = recordLiveStageEdit({
        projectRoot: root,
        sessionId: SES,
        toolName: 'Edit',
        targetPath: 'tests/foo.test.ts',
        agent,
        now,
      });
      expect(stage).toBe('development');
    }
    expect(kinds('stage_start', 'checks')).toHaveLength(0);
    expect(kinds('stage_start', 'development')).toHaveLength(1);
  });

  it('AC-8: a test edit by the orchestrator still opens checks', () => {
    const now = clock();
    seedPreCode(now);
    for (const agent of [undefined, 'orchestrator']) {
      expect(
        recordLiveStageEdit({
          projectRoot: root,
          sessionId: SES,
          toolName: 'Edit',
          targetPath: 'tests/foo.test.ts',
          ...(agent ? { agent } : {}),
          now,
        }),
      ).toBe('checks');
    }
    expect(kinds('stage_start', 'checks')).toHaveLength(1);
  });

  it('AC-8: an agent outside the stage-helper list uses the file-type rule', () => {
    const now = clock();
    seedPreCode(now);
    for (const agent of ['paqad-expert', 'my-own-agent']) {
      expect(
        recordLiveStageEdit({
          projectRoot: root,
          sessionId: SES,
          toolName: 'Edit',
          targetPath: 'tests/foo.test.ts',
          agent,
          now,
        }),
      ).toBe('checks');
    }
    expect(helperEditStage('paqad-checks', 'development')).toBe('checks');
    expect(helperEditStage('paqad-documentation-sync', 'development')).toBe('documentation_sync');
    expect(helperEditStage(undefined, 'checks')).toBe('checks');
  });

  it('AC-2: a later edit stage starts without ending the earlier edit stage', () => {
    const now = clock();
    seedPreCode(now);
    recordLiveStageEdit({
      projectRoot: root,
      sessionId: SES,
      toolName: 'Edit',
      targetPath: 'src/foo.ts',
      now,
    });
    recordLiveStageEdit({
      projectRoot: root,
      sessionId: SES,
      toolName: 'Write',
      targetPath: 'tests/foo.test.ts',
      now,
    });

    expect(kinds('stage_end', 'development')).toHaveLength(0);
    expect(kinds('stage_start', 'checks')).toHaveLength(1);
    expect(stageIndex('development')).toBeLessThan(stageIndex('checks'));
  });

  it('is idempotent within a stage: two development edits yield one stage_start', () => {
    const now = clock();
    seedPreCode(now);
    recordLiveStageEdit({
      projectRoot: root,
      sessionId: SES,
      toolName: 'Edit',
      targetPath: 'src/a.ts',
      now,
    });
    recordLiveStageEdit({
      projectRoot: root,
      sessionId: SES,
      toolName: 'Edit',
      targetPath: 'src/b.ts',
      now,
    });
    expect(kinds('stage_start', 'development')).toHaveLength(1);
  });

  it('AC-4: an earlier edit stage after a later one is still recorded', () => {
    const now = clock();
    seedPreCode(now);
    recordLiveStageEdit({
      projectRoot: root,
      sessionId: SES,
      toolName: 'Write',
      targetPath: 'tests/foo.test.ts',
      now,
    });
    const stage = recordLiveStageEdit({
      projectRoot: root,
      sessionId: SES,
      toolName: 'Edit',
      targetPath: 'src/foo.ts',
      now,
    });
    expect(stage).toBe('development');
    expect(kinds('stage_start', 'development')).toHaveLength(1);
  });

  it('starting an edit stage ends an open pre-code stage', () => {
    const now = clock();
    recordMarkedStage(root, { sessionId: SES, stage: 'planning', phase: 'start', now });
    recordMarkedStage(root, { sessionId: SES, stage: 'specification', phase: 'start', now });
    recordLiveStageEdit({
      projectRoot: root,
      sessionId: SES,
      toolName: 'Edit',
      targetPath: 'src/foo.ts',
      now,
    });
    expect(kinds('stage_end', 'specification')).toHaveLength(1);
    expect(kinds('stage_start', 'development')).toHaveLength(1);
  });

  it('a stage ended by the turn-end backstop starts again on its next edit', () => {
    const now = clock();
    seedPreCode(now);
    const edit = () =>
      recordLiveStageEdit({
        projectRoot: root,
        sessionId: SES,
        toolName: 'Edit',
        targetPath: 'src/foo.ts',
        now,
      });
    edit();
    recordMarkedStage(root, { sessionId: SES, stage: 'development', phase: 'end', now });
    edit();
    edit();
    expect(kinds('stage_start', 'development')).toHaveLength(2);
  });

  it('a non-stage-bearing edit (lockfile) records nothing', () => {
    seedPreCode(clock());
    const stage = recordLiveStageEdit({
      projectRoot: root,
      sessionId: SES,
      toolName: 'Edit',
      targetPath: 'pnpm-lock.yaml',
      now: clock(),
    });
    expect(stage).toBeNull();
    expect(kinds('stage_start', 'development')).toHaveLength(0);
    expect(kinds('stage_start', 'checks')).toHaveLength(0);
  });
});

describe('recordMarkedStage — the shared marker seam (non-mutation stages)', () => {
  let root: string;
  const SES = 'ses_mark';

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'paqad-marked-'));
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('records a script-minted start then end for a marked stage', () => {
    const now = clock();
    expect(
      recordMarkedStage(root, { sessionId: SES, stage: 'planning', phase: 'start', now }).ok,
    ).toBe(true);
    expect(
      recordMarkedStage(root, { sessionId: SES, stage: 'planning', phase: 'end', now }).ok,
    ).toBe(true);
    const dir = currentFeature(root, SES)!;
    const rows = readFeatureStageUnit(root, dir);
    expect(
      rows.find((r) => r.kind === 'stage_start' && r.stage === 'planning')?.evidence_source,
    ).toBe('live-mark');
    expect(rows.some((r) => r.kind === 'stage_end' && r.stage === 'planning')).toBe(true);
  });

  it('ignores an unknown stage token (no row, returns false)', () => {
    expect(recordMarkedStage(root, { sessionId: SES, stage: 'bogus', phase: 'start' }).ok).toBe(
      false,
    );
    expect(currentFeature(root, SES)).toBeNull();
  });

  it('a titled start titles the active untitled change instead of opening a second one', () => {
    recordMarkedStage(root, { sessionId: SES, stage: 'planning', phase: 'start' });
    const first = currentFeature(root, SES)!;
    expect(first.startsWith('change-')).toBe(true);
    expect(
      recordMarkedStage(root, {
        sessionId: SES,
        stage: 'planning',
        phase: 'start',
        title: 'Route first workflows',
        issue: '339',
        now: () => new Date(Date.now() + 11_000),
      }).ok,
    ).toBe(true);
    const titled = currentFeature(root, SES)!;
    expect(titled.startsWith('339-route-first-workflows-')).toBe(true);
    expect(titled.endsWith(first.slice('change-'.length))).toBe(true);
    expect(readFeatureRecord(root, titled)?.title).toBe('Route first workflows');
    expect(
      readdirSync(join(root, PATHS.FEATURE_EVIDENCE_DIR)).filter((d) => d !== '_session'),
    ).toEqual([titled]);
    expect(
      readFeatureStageUnit(root, titled).filter(
        (r) => r.kind === 'stage_start' && r.stage === 'planning',
      ),
    ).toHaveLength(2);
  });

  it('a titled start on an already titled change still opens a fresh named feature', () => {
    recordMarkedStage(root, {
      sessionId: SES,
      stage: 'planning',
      phase: 'start',
      title: 'First change',
    });
    const first = currentFeature(root, SES)!;
    recordMarkedStage(root, {
      sessionId: SES,
      stage: 'planning',
      phase: 'start',
      title: 'Route first workflows',
      issue: '339',
    });
    const second = currentFeature(root, SES)!;
    expect(second).not.toBe(first);
    expect(second.startsWith('339-route-first-workflows-')).toBe(true);
  });

  it('a title on an END is ignored (attaches to the active change, no new feature)', () => {
    recordMarkedStage(root, { sessionId: SES, stage: 'planning', phase: 'start' });
    const active = currentFeature(root, SES)!;
    recordMarkedStage(root, {
      sessionId: SES,
      stage: 'planning',
      phase: 'end',
      title: 'ignored on end',
      issue: null,
    });
    expect(currentFeature(root, SES)).toBe(active);
  });

  it('closes the dangling last mutation stage when review is marked', () => {
    const now = clock();
    recordMarkedStage(root, { sessionId: SES, stage: 'planning', phase: 'start', now });
    recordMarkedStage(root, { sessionId: SES, stage: 'planning', phase: 'end', now });
    recordMarkedStage(root, { sessionId: SES, stage: 'specification', phase: 'start', now });
    recordMarkedStage(root, { sessionId: SES, stage: 'specification', phase: 'end', now });
    recordLiveStageEdit({
      projectRoot: root,
      sessionId: SES,
      toolName: 'Edit',
      targetPath: 'src/app.ts',
      now,
    });
    recordLiveStageEdit({
      projectRoot: root,
      sessionId: SES,
      toolName: 'Edit',
      targetPath: 'tests/app.test.ts',
      now,
    });
    recordLiveStageEdit({
      projectRoot: root,
      sessionId: SES,
      toolName: 'Edit',
      targetPath: 'docs/app.md',
      now,
    });

    const dir = currentFeature(root, SES)!;
    const before = readFeatureStageUnit(root, dir);
    expect(before.some((r) => r.kind === 'stage_start' && r.stage === 'documentation_sync')).toBe(
      true,
    );
    expect(before.some((r) => r.kind === 'stage_end' && r.stage === 'documentation_sync')).toBe(
      false,
    );

    expect(
      recordMarkedStage(root, { sessionId: SES, stage: 'review', phase: 'start', now }).ok,
    ).toBe(true);
    const after = readFeatureStageUnit(root, dir);
    expect(after.some((r) => r.kind === 'stage_end' && r.stage === 'documentation_sync')).toBe(
      true,
    );
    expect(after.some((r) => r.kind === 'stage_start' && r.stage === 'review')).toBe(true);
    expect(after.some((r) => r.kind === 'stage_end' && r.stage === 'review')).toBe(false);
  });

  it('a titled start on a fresh feature closes nothing (no earlier rows)', () => {
    const now = clock();
    expect(
      recordMarkedStage(root, {
        sessionId: SES,
        stage: 'planning',
        phase: 'start',
        title: 'fresh feature',
        issue: '380',
        now,
      }).ok,
    ).toBe(true);
    const dir = currentFeature(root, SES)!;
    const rows = readFeatureStageUnit(root, dir);
    expect(rows.filter((r) => r.kind === 'stage_start')).toHaveLength(1);
    expect(rows.some((r) => r.kind === 'stage_start' && r.stage === 'planning')).toBe(true);
    expect(rows.some((r) => r.kind === 'stage_end')).toBe(false);
  });

  it('returns false (never throws) when the ledger write itself fails', () => {
    const fileRoot = join(tmpdir(), `paqad-marked-file-${SES}-${process.pid}`);
    writeFileSync(fileRoot, 'not a directory');
    expect(
      recordMarkedStage(fileRoot, { sessionId: SES, stage: 'planning', phase: 'start' }).ok,
    ).toBe(false);
    expect(
      recordMarkedStage(fileRoot, { sessionId: SES, stage: 'planning', phase: 'end' }).ok,
    ).toBe(false);
    rmSync(fileRoot, { force: true });
  });
});

describe('recordLiveStageEdits — one live-mark row per patch path', () => {
  let root: string;
  const SES = 'ses_batch';

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'paqad-live-batch-'));
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  function rows(): SessionLedgerRow[] {
    const dir = currentFeature(root, SES);
    return dir ? readFeatureStageUnit(root, dir) : [];
  }

  function seedPreCode(now: () => Date, adapter?: string): void {
    for (const stage of ['planning', 'specification'] as const) {
      recordMarkedStage(root, { sessionId: SES, stage, phase: 'start', now, adapter });
      recordMarkedStage(root, { sessionId: SES, stage, phase: 'end', now, adapter });
    }
  }

  it('records one row per distinct stage across the patch paths, attributed to the host', () => {
    const now = clock();
    seedPreCode(now, 'codex-cli');
    const recorded = recordLiveStageEdits({
      projectRoot: root,
      sessionId: SES,
      toolName: 'apply_patch',
      targetPaths: ['src/a.ts', 'src/b.ts', 'tests/a.test.ts'],
      adapter: 'codex-cli',
      now,
    });
    expect(recorded).toEqual(['development', 'checks']);
    const dev = rows().find((r) => r.kind === 'stage_start' && r.stage === 'development');
    const checks = rows().find((r) => r.kind === 'stage_start' && r.stage === 'checks');
    expect(dev).not.toHaveProperty('adapter');
    expect(checks).not.toHaveProperty('adapter');
    expect(readFeatureRecord(root, currentFeature(root, SES)!)?.adapter).toBe('codex-cli');
  });

  it('defaults attribution to claude-code when no adapter is passed', () => {
    const now = clock();
    seedPreCode(now);
    recordLiveStageEdits({
      projectRoot: root,
      sessionId: SES,
      toolName: 'Edit',
      targetPaths: ['src/a.ts'],
      now,
    });
    const dev = rows().find((r) => r.kind === 'stage_start' && r.stage === 'development');
    expect(dev).toBeDefined();
    expect(readFeatureRecord(root, currentFeature(root, SES)!)?.adapter).toBe('claude-code');
  });

  it('records nothing for a patch touching only non-stage-bearing paths', () => {
    const now = clock();
    seedPreCode(now, 'codex-cli');
    const recorded = recordLiveStageEdits({
      projectRoot: root,
      sessionId: SES,
      toolName: 'apply_patch',
      targetPaths: ['.paqad/x.json', 'package.json'],
      adapter: 'codex-cli',
      now,
    });
    expect(recorded).toEqual([]);
  });
});

describe('recordLiveStageEdit — lane-aware pre-code defer', () => {
  let root: string;
  const SES = 'ses_lane_writer';

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'paqad-live-lane-'));
    mkdirSync(join(root, '.paqad'), { recursive: true });
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  function rows(): SessionLedgerRow[] {
    const dir = currentFeature(root, SES);
    return dir ? readFeatureStageUnit(root, dir) : [];
  }
  const started = (stage: string) =>
    rows().filter((r) => r.kind === 'stage_start' && r.stage === stage);

  function openWithLaneAndPlanning(lane: 'fast' | 'graduated' | 'full' | null): void {
    const { ordinal } = openStageEvidence(root, { sessionId: SES, adapter: 'claude-code', lane });
    startStage(root, 'planning', { sessionId: SES, ordinal, adapter: 'claude-code' });
  }

  function writeSensitiveModuleMap(): void {
    mkdirSync(join(root, 'docs/instructions/rules'), { recursive: true });
    writeFileSync(
      join(root, PATHS.MODULE_MAP),
      `version: 2
modules:
  - slug: secure-core
    name: Secure Core
    sensitivity: high
    sources:
      - src/secure
`,
      'utf8',
    );
  }

  it('AC-1: fast lane with only planning records development on a src edit', () => {
    openWithLaneAndPlanning('fast');
    const stage = recordLiveStageEdit({
      projectRoot: root,
      sessionId: SES,
      toolName: 'Edit',
      targetPath: 'src/foo.ts',
      now: clock(),
    });
    expect(stage).toBe('development');
    expect(started('development')).toHaveLength(1);
    expect(started('development')[0]?.evidence_source).toBe('live-mark');
  });

  it('AC-1: fast lane with only planning records checks on a test edit', () => {
    openWithLaneAndPlanning('fast');
    const stage = recordLiveStageEdit({
      projectRoot: root,
      sessionId: SES,
      toolName: 'Write',
      targetPath: 'tests/foo.test.ts',
      now: clock(),
    });
    expect(stage).toBe('checks');
    expect(started('checks')).toHaveLength(1);
  });

  it('AC-2: graduated/full/null lane still defer until specification also starts', () => {
    for (const lane of ['graduated', 'full', null] as const) {
      rmSync(root, { recursive: true, force: true });
      mkdirSync(join(root, '.paqad'), { recursive: true });
      openWithLaneAndPlanning(lane);
      const stage = recordLiveStageEdit({
        projectRoot: root,
        sessionId: SES,
        toolName: 'Edit',
        targetPath: 'src/foo.ts',
        now: clock(),
      });
      expect(stage, `lane=${String(lane)}`).toBeNull();
      expect(rows().some((r) => r.kind === 'stage_start' && r.stage === 'development')).toBe(false);
    }
  });

  it('AC-3: a fast-lane edit to a sensitivity:high path is floored to full — writer records nothing', () => {
    writeSensitiveModuleMap();
    openWithLaneAndPlanning('fast');
    const sensitive = recordLiveStageEdit({
      projectRoot: root,
      sessionId: SES,
      toolName: 'Edit',
      targetPath: 'src/secure/thing.ts',
      now: clock(),
    });
    expect(sensitive).toBeNull();
    expect(started('development')).toHaveLength(0);

    const normal = recordLiveStageEdit({
      projectRoot: root,
      sessionId: SES,
      toolName: 'Edit',
      targetPath: 'src/foo.ts',
      now: clock(),
    });
    expect(normal).toBe('development');
  });

  it('AC-5: a fast-lane run records development and checks, and a docs edit counts as development', () => {
    openWithLaneAndPlanning('fast');
    const now = clock();
    recordLiveStageEdit({
      projectRoot: root,
      sessionId: SES,
      toolName: 'Edit',
      targetPath: 'src/x.ts',
      now,
    });
    recordLiveStageEdit({
      projectRoot: root,
      sessionId: SES,
      toolName: 'Write',
      targetPath: 'tests/x.test.ts',
      now,
    });
    recordLiveStageEdit({
      projectRoot: root,
      sessionId: SES,
      toolName: 'Edit',
      targetPath: 'README.md',
      now,
    });

    for (const stage of ['development', 'checks']) {
      const starts = started(stage);
      expect(starts, stage).toHaveLength(1);
      expect(starts[0]?.evidence_source, stage).toBe('live-mark');
    }
    expect(started('documentation_sync')).toHaveLength(0);
  });
});

describe('recordLiveStageEdit — interleaved edit sequence', () => {
  let root: string;
  const SES = 'ses_interleaved';
  const SEQUENCE = ['src/a.ts', 'SECURITY.md', 'src/manifest-build.ts', 'tests/a.test.ts'];

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'paqad-live-interleaved-'));
    mkdirSync(join(root, '.paqad'), { recursive: true });
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  function rows(): SessionLedgerRow[] {
    const dir = currentFeature(root, SES);
    return dir ? readFeatureStageUnit(root, dir) : [];
  }
  const started = (stage: string) =>
    rows().filter((r) => r.kind === 'stage_start' && r.stage === stage);

  function openAndPlan(lane: 'fast' | 'graduated', now: () => Date): void {
    const { ordinal } = openStageEvidence(root, { sessionId: SES, adapter: 'claude-code', lane });
    startStage(root, 'planning', { sessionId: SES, ordinal, adapter: 'claude-code', now });
    if (lane !== 'fast') {
      recordMarkedStage(root, { sessionId: SES, stage: 'specification', phase: 'start', now });
    }
  }

  function edit(targetPath: string, now: () => Date): void {
    recordLiveStageEdit({ projectRoot: root, sessionId: SES, toolName: 'Edit', targetPath, now });
  }

  it('fast lane: records development and checks, never documentation_sync', () => {
    const now = clock();
    openAndPlan('fast', now);
    for (const path of SEQUENCE) edit(path, now);

    expect(started('development')).toHaveLength(1);
    expect(started('checks')).toHaveLength(1);
    expect(started('documentation_sync')).toHaveLength(0);
  });

  it('graduated lane: records development, documentation_sync and checks with no ordering violation', () => {
    const now = clock();
    openAndPlan('graduated', now);
    for (const path of SEQUENCE) edit(path, now);

    expect(started('development')).toHaveLength(1);
    expect(started('documentation_sync')).toHaveLength(1);
    expect(started('checks')).toHaveLength(1);
    const fold = foldRowsWithKey(rows(), { sessionId: SES, changeKey: 'c', promptOrdinal: 0 });
    expect(fold.completeness.ordering_violations).toEqual([]);
  });
});

describe('a marked start beside another running stage agent', () => {
  let root: string;
  const SES = 'ses_beside';

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'paqad-live-beside-'));
    mkdirSync(join(root, '.paqad'), { recursive: true });
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  function openReview(now: () => Date): string {
    recordMarkedStage(root, { sessionId: SES, stage: 'review', phase: 'start', now });
    const dir = currentFeature(root, SES)!;
    appendFeatureStageRow(
      root,
      SES,
      dir,
      {
        kind: 'stage-agent',
        stage: 'review',
        agent: 'paqad-review',
        agent_id: 'r1',
        event_status: 'started',
        tokens_used: 0,
        tokens_not_recarried: 0,
        estimate: true,
      },
      now,
    );
    return dir;
  }

  const reviewEnds = (dir: string) =>
    readFeatureStageUnit(root, dir).filter((r) => r.kind === 'stage_end' && r.stage === 'review');

  it('AC-1, AC-3: a documentation_sync start by another agent leaves review open and its hold live', () => {
    const now = clock();
    const dir = openReview(now);
    expect(
      recordMarkedStage(root, {
        sessionId: SES,
        stage: 'documentation_sync',
        phase: 'start',
        agentId: 'd1',
        now,
      }).ok,
    ).toBe(true);
    expect(reviewEnds(dir)).toHaveLength(0);
    expect(liveStageAgents(readFeatureStageUnit(root, dir)).map((h) => h.agentId)).toEqual(['r1']);
  });

  it('AC-1: a start named for another stage agent, with no agent id, leaves review open', () => {
    const now = clock();
    const dir = openReview(now);
    recordMarkedStage(root, {
      sessionId: SES,
      stage: 'documentation_sync',
      phase: 'start',
      agent: 'paqad:paqad-documentation-sync',
      now,
    });
    expect(reviewEnds(dir)).toHaveLength(0);
  });

  it('AC-6: review folds complete after its own stage end with its artifact', () => {
    const now = clock();
    const dir = openReview(now);
    recordMarkedStage(root, {
      sessionId: SES,
      stage: 'documentation_sync',
      phase: 'start',
      agentId: 'd1',
      now,
    });
    recordMarkedStage(root, { sessionId: SES, stage: 'documentation_sync', phase: 'end', now });
    expect(reviewEnds(dir)).toHaveLength(0);
    writeFileSync(join(root, 'review.json'), '{"verdict":"safe-to-merge"}');
    recordMarkedStage(root, {
      sessionId: SES,
      stage: 'review',
      phase: 'end',
      artifactPaths: ['review.json'],
      now,
    });
    const rows = readFeatureStageUnit(root, dir);
    expect(reviewEnds(dir)).toHaveLength(1);
    expect(liveStageAgents(rows)).toEqual([]);
    const fold = foldRowsWithKey(rows, { sessionId: SES, changeKey: 'c', promptOrdinal: 0 });
    expect(fold.stages.find((s) => s.stage === 'review')?.state).toBe('complete');
  });

  it('still closes an open stage when no other agent holds it', () => {
    const now = clock();
    recordMarkedStage(root, { sessionId: SES, stage: 'review', phase: 'start', now });
    const dir = currentFeature(root, SES)!;
    recordMarkedStage(root, {
      sessionId: SES,
      stage: 'documentation_sync',
      phase: 'start',
      agentId: 'd1',
      now,
    });
    expect(reviewEnds(dir)).toHaveLength(1);
  });

  it('still closes a stage the starting agent itself holds', () => {
    const now = clock();
    const dir = openReview(now);
    recordMarkedStage(root, {
      sessionId: SES,
      stage: 'documentation_sync',
      phase: 'start',
      agentId: 'r1',
      now,
    });
    expect(reviewEnds(dir)).toHaveLength(1);
  });
});

describe('recordMarkedStage returns its reason (B5)', () => {
  it('AC-20: names an unknown stage as unknown-stage and a writer failure as error', () => {
    expect(
      recordMarkedStage(join(tmpdir(), 'paqad-unused'), {
        sessionId: 'ses_reason',
        stage: 'nonsense',
        phase: 'start',
      }),
    ).toEqual({ ok: false, reason: 'unknown-stage', message: 'unknown stage "nonsense"' });
    const fileRoot = join(tmpdir(), `paqad-marked-reason-${process.pid}`);
    writeFileSync(fileRoot, 'not a directory');
    const failed = recordMarkedStage(fileRoot, {
      sessionId: 'ses_reason',
      stage: 'planning',
      phase: 'start',
    });
    expect(failed.ok).toBe(false);
    expect(failed.ok ? null : failed.reason).toBe('error');
    rmSync(fileRoot, { force: true });
  });

  it('AC-20: a writer failure that is not an Error still returns its text as the message', async () => {
    vi.resetModules();
    vi.doMock('@/stage-evidence/recorder.js', async (importOriginal) => ({
      ...(await importOriginal<typeof import('@/stage-evidence/recorder.js')>()),
      endStage: () => {
        throw 'the ledger refused the row';
      },
    }));
    try {
      const fresh = await import('@/stage-evidence/live-writer.js');
      expect(
        fresh.recordMarkedStage(join(tmpdir(), 'paqad-unused'), {
          sessionId: 'ses_reason',
          stage: 'planning',
          phase: 'end',
        }),
      ).toEqual({ ok: false, reason: 'error', message: 'the ledger refused the row' });
    } finally {
      vi.doUnmock('@/stage-evidence/recorder.js');
      vi.resetModules();
    }
  });
});

describe('recordMarkedStage — stage checkpoints in local refs (RES-3, AC-26)', () => {
  let root: string;
  const SES = 'ses_checkpoint';

  function gitIn(...args: string[]): string {
    return execFileSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  }

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'paqad-live-checkpoint-'));
    gitIn('init', '-q');
    gitIn('config', 'user.email', 't@example.com');
    gitIn('config', 'user.name', 'Test');
    gitIn('config', 'commit.gpgsign', 'false');
    writeFileSync(join(root, '.gitignore'), '.paqad/\n');
    writeFileSync(join(root, 'a.txt'), 'a\n');
    gitIn('add', '-A');
    gitIn('commit', '-q', '-m', 'first');
    mkdirSync(join(root, '.paqad'), { recursive: true });
    recordMarkedStage(root, {
      sessionId: SES,
      stage: 'planning',
      phase: 'start',
      title: 'checkpoint rows',
    });
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  function endRows(stage: string): SessionLedgerRow[] {
    const dir = currentFeature(root, SES)!;
    return readFeatureStageUnit(root, dir).filter(
      (row) => row.kind === 'stage_end' && row.stage === stage,
    );
  }

  it('AC-26: a finished stage row carries the commit id its checkpoint ref points to', () => {
    writeFileSync(join(root, 'plan.md'), 'the plan\n');
    expect(recordMarkedStage(root, { sessionId: SES, stage: 'planning', phase: 'end' }).ok).toBe(
      true,
    );
    const change = featureChangeKey(currentFeature(root, SES)!);
    const [row] = endRows('planning');
    expect(row!.checkpoint).toMatch(/^[0-9a-f]{40}$/);
    expect(row!.checkpoint).toBe(readCheckpoint(root, change, 'planning'));
    expect(gitIn('rev-parse', `refs/paqad/checkpoints/${change}/planning`)).toBe(row!.checkpoint);
    expect(gitIn('show', `${row!.checkpoint as string}:plan.md`)).toBe('the plan');
    expect(row).not.toHaveProperty('checkpoint_skipped');
    expect(gitIn('status', '--porcelain')).toBe('?? plan.md');
  });

  it('AC-26: a continued stage keeps both rows, overwrites its ref, and the last row counts', () => {
    recordMarkedStage(root, { sessionId: SES, stage: 'planning', phase: 'end' });
    recordMarkedStage(root, { sessionId: SES, stage: 'development', phase: 'start' });
    writeFileSync(join(root, 'first.ts'), 'export const a = 1;\n');
    recordMarkedStage(root, { sessionId: SES, stage: 'development', phase: 'end' });
    const [first] = endRows('development');
    recordMarkedStage(root, { sessionId: SES, stage: 'development', phase: 'start' });
    writeFileSync(join(root, 'second.ts'), 'export const b = 2;\n');
    recordMarkedStage(root, { sessionId: SES, stage: 'development', phase: 'end' });

    const rows = endRows('development');
    const change = featureChangeKey(currentFeature(root, SES)!);
    const ref = readCheckpoint(root, change, 'development');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual(first);
    expect(rows[1]!.checkpoint).toBe(ref);
    expect(rows[0]!.checkpoint).not.toBe(ref);
    expect(countingCheckpointRow(rows, 'development', ref)).toEqual(rows[1]);
    expect(countingCheckpointRow(rows, 'development', null)).toBeNull();
    expect(validateStageEvidenceRow(rows[1])).toEqual([]);
  });

  it('AC-26: a stage end outside a git repository records the row with no checkpoint', () => {
    rmSync(join(root, '.git'), { recursive: true, force: true });
    expect(recordMarkedStage(root, { sessionId: SES, stage: 'planning', phase: 'end' }).ok).toBe(
      true,
    );
    expect(endRows('planning')[0]).not.toHaveProperty('checkpoint');
  });
});
