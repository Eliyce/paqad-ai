import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { PATHS } from '@/core/constants/paths.js';
import { createPendingDecision } from '@/decisions/authoring.js';
import { featureChangeKey, featureFilePath } from '@/feature-evidence/paths.js';
import {
  appendFeatureStageRow,
  openFeatureChange,
  recordChangeConstants,
} from '@/feature-evidence/stage-ledger.js';
import { appendFixProofRow, type FixProofRow } from '@/fix-protocol/fix-proof-record.js';
import { hudSnapshotPath } from '@/hud/files.js';
import { writeRuleStopRecord } from '@/hud/last-block.js';
import { writeHudReceipt } from '@/hud/receipt-file.js';
import { isHudRefreshVerb, refreshHudSnapshot } from '@/hud/refresh.js';
import type { DuplicationReport } from '@/duplication/report.js';
import type { DuplicationFinding } from '@/duplication/types.js';
import {
  appendDuplicationRun,
  appendRuleRun,
  BUNDLE_FINDINGS_CAP,
} from '@/feature-evidence/bundle-ledgers.js';
import {
  buildHudSnapshot,
  buildShip,
  computeHudFlags,
  computeHudHeadline,
  HUD_SNAPSHOT_SCHEMA,
  type HudFindingsScan,
  writeHudSnapshot,
  writeHudSnapshotSafe,
} from '@/hud/snapshot.js';
import { writeWorkflowState } from '@/pipeline/workflow-state.js';
import {
  writeExpertNotes,
  writeExpertRoster,
  writeExpertSynthesis,
} from '@/spec-pipeline/run-store.js';
import {
  appendHighTableRow,
  CHIEF_ROLE,
  recordDoneRow,
  recordSeatedRows,
  recordWritingRow,
} from '@/spec-pipeline/high-table.js';
import { persistLedgerSessionId } from '@/rag-ledger/session.js';
import { endStage, startStage } from '@/stage-evidence/recorder.js';
import { raiseTechDebt } from '@/tech-debt/index.js';
import { VERIFICATION_GATES } from '@/core/types/verification.js';
import {
  readFeatureDelivery,
  reconcileDeliveryFromGit,
  recordShip,
  stampMergeCommit,
  writeFeatureDelivery,
  type DeliveryRecord,
} from '@/feature-evidence/delivery.js';

import {
  checkout,
  cleanupScopeFixtures,
  commit,
  openChangeHere,
  repoRoot,
  runStage,
} from './scope-fixtures.js';
import { qaVerdictsFor } from '../../shared/qa-verdicts.js';

const NOW = () => new Date('2026-10-18T09:00:00.000Z');
const roots: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true });
});

function onboardedRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'paqad-hud-snapshot-'));
  roots.push(root);
  mkdirSync(join(root, '.paqad'), { recursive: true });
  writeFileSync(join(root, PATHS.FRAMEWORK_PATH), '~/.paqad-ai/current\n');
  return root;
}

function openChange(
  root: string,
  session: string,
  lane: 'fast' | 'graduated' | 'full',
  title: string,
): string {
  const dir = openFeatureChange(root, session, {
    adapter: 'claude-code',
    title,
    issue: title.split(' ')[0]!,
    lane,
  });
  persistLedgerSessionId(root, session);
  writeWorkflowState(root, session, {
    active: { workflow: 'feature-development', lane, reason: `a ${lane} change` },
    paused: [],
  });
  return dir;
}

function completeStage(root: string, session: string, stage: string, artifact?: string): void {
  startStage(root, stage, { sessionId: session, adapter: 'claude-code' });
  if (artifact) writeFileSync(join(root, artifact), `{"${stage}":true}`);
  endStage(
    root,
    stage,
    { artifactPaths: artifact ? [artifact] : [] },
    { sessionId: session, adapter: 'claude-code' },
  );
}

function writeBundleJson(
  root: string,
  dir: string,
  file: 'experts' | 'clarification' | 'specification',
  body: unknown,
): void {
  writeFileSync(join(root, featureFilePath(dir, file)), JSON.stringify(body));
}

function seats(roles: string[]): unknown {
  return {
    roster: roles.map((role) => ({
      role,
      reason: `${role} reason`,
      origin: 'standing',
      budget_tokens: 5000,
      tokens_used: 1200,
    })),
  };
}

function evidenceRow(
  code: string,
  verdict: string,
  recordedAt = '2026-10-18T08:59:00.000Z',
): string {
  return JSON.stringify({
    schema_version: 2,
    doc_type: 'paqad.evidence',
    recorded_at: recordedAt,
    engine: 'verification-gate',
    code,
    subject_digest: 'sd',
    verdict,
    strength_class: 'deterministic',
    content_hash: `h-${code}-${verdict}`,
    detail: `${code} ${verdict}`,
  });
}

describe('buildHudSnapshot', () => {
  it('ORD-490 fast lane: no High Table, a running build, no rules flag before Build ends', () => {
    const root = onboardedRoot();
    const S = 'ses-490';
    openChange(root, S, 'fast', 'ORD-490 copy fix');
    completeStage(root, S, 'planning', 'plan-490.json');
    startStage(root, 'development', { sessionId: S, adapter: 'claude-code' });

    const snapshot = buildHudSnapshot(root, S, { now: NOW });

    expect(snapshot).toMatchObject({
      schema: HUD_SNAPSHOT_SCHEMA,
      session_id: S,
      generated_at: '2026-10-18T09:00:00.000Z',
      active: true,
      route: 'feature-development',
      lane: 'fast',
      lane_reason: 'a fast change',
      table: null,
      claims: [],
      last_block: null,
      cost: null,
      isolation: { status: 'not-applicable', stages: 0 },
      verdict: null,
    });
    expect(snapshot.change).toMatchObject({ issue: 'ORD-490' });
    expect(snapshot.headline).toMatchObject({ row: 15, text: 'Building', tone: 'working' });
    const planning = snapshot.stages.find((stage) => stage.stage === 'planning');
    expect(planning).toMatchObject({
      state: 'complete',
      proof_file: 'plan-490.json',
      mandatory: true,
      duration_unreliable: false,
    });
    expect(snapshot.stages.find((stage) => stage.stage === 'ticket_intake')?.mandatory).toBe(false);
    expect(snapshot.lane_stages).toEqual(['planning', 'development', 'checks']);
    expect(snapshot.stages.find((stage) => stage.stage === 'review')?.mandatory).toBe(false);
    expect(snapshot.flags.map((flag) => flag.id)).toEqual([]);
    expect(snapshot.rules).toEqual({ recorded: false, applicable: null, loaded_at: null });
    expect(snapshot.ship).toMatchObject({ commits: 0, push: null, pr: null, ci: null });
    const expected = Object.fromEntries(
      snapshot.evidence_expected.map((entry) => [entry.file, entry.expectation]),
    );
    expect(expected['feature.json']).toBe('always');
    expect(expected['checks.json']).toBe('if present');
    expect(expected['request.md']).toBe('off here');
    expect(expected['clarification.json']).toBe('off here');
    expect(expected['experts.json']).toBe('off here');
    expect(snapshot.evidence_expected.find((e) => e.file === 'feature.json')?.present).toBe(true);
  });

  it('ORD-482 graduated lane: four seats, a waiting decision, stages run inline', () => {
    const root = onboardedRoot();
    const S = 'ses-482';
    const dir = openChange(root, S, 'graduated', 'ORD-482 keep copied phone');
    completeStage(root, S, 'planning', 'plan-482.json');
    writeBundleJson(
      root,
      dir,
      'experts',
      seats(['product-owner', 'application-architect', 'user-flow-writer', 'qa-engineer']),
    );
    writeBundleJson(root, dir, 'clarification', {
      questions: { counts: { asked: 2, answered: 1, auto_answered: 1, deferred: 0 } },
    });
    const { id } = createPendingDecision(root, {
      category: 'fix.proof_method',
      title: 'How do we prove the copied phone survives a re-sync?',
      context: 'The QA engineer recommends a failing test first.',
      options: [
        { option_key: 'test', label: 'Write a failing test first' },
        { option_key: 'manual', label: 'Check it by hand' },
      ],
      change: featureChangeKey(dir),
    });

    const snapshot = buildHudSnapshot(root, S, { now: NOW });

    expect(snapshot.lane).toBe('graduated');
    expect(snapshot.table?.seats.map((seat) => seat.role)).toEqual([
      'product-owner',
      'application-architect',
      'user-flow-writer',
      'qa-engineer',
    ]);
    expect(snapshot.table?.seats[0]).toEqual({
      role: 'product-owner',
      reason: 'product-owner reason',
      origin: 'standing',
      state: 'done',
      seated_at: null,
      started_at: null,
      done_at: null,
      budget_tokens: 5000,
      clamped: null,
      tokens_estimate: 1200,
      tokens: null,
      tokens_exact: false,
      findings: null,
      late: false,
      track_record: null,
    });
    expect(snapshot.questions).toEqual({ asked: 2, answered: 1, auto_answered: 1, deferred: 0 });
    expect(snapshot.decisions.pending).toMatchObject([
      {
        id,
        category: 'fix.proof_method',
        question: 'How do we prove the copied phone survives a re-sync?',
        score_state: 'unrated',
        readable: true,
      },
    ]);
    expect(snapshot.decisions.resolved_rows).toEqual([]);
    expect(snapshot.decisions.elsewhere).toBe(0);
    expect(snapshot.headline).toMatchObject({
      row: 6,
      text: 'Waiting for your answer',
      tone: 'needs-you',
    });
    expect(snapshot.isolation?.status).toBe('not-applicable');
    expect(snapshot.flags.map((flag) => flag.id)).not.toContain('isolation-missing');
    const expected = Object.fromEntries(
      snapshot.evidence_expected.map((entry) => [entry.file, entry.expectation]),
    );
    expect(expected['request.md']).toBe('on here');
    expect(expected['experts.json']).toBe('on here');
  });

  it('flags missing isolation on graduated when stage_isolation_lanes names it', () => {
    vi.stubEnv('PAQAD_STAGE_ISOLATION_LANES', 'graduated,full');
    const root = onboardedRoot();
    const S = 'ses-482b';
    openChange(root, S, 'graduated', 'ORD-482 keep copied phone');
    completeStage(root, S, 'planning', 'plan-482.json');

    const snapshot = buildHudSnapshot(root, S, { now: NOW });

    expect(snapshot.isolation?.status).toBe('expected');
    expect(snapshot.flags.map((flag) => flag.id)).toContain('isolation-missing');
  });

  it('reads the pipeline files as off for a spec frozen before the pipeline was on', () => {
    const root = onboardedRoot();
    const S = 'ses-483';
    const dir = openChange(root, S, 'graduated', 'ORD-483 older open change');
    writeBundleJson(root, dir, 'specification', { spec_file: 'spec.md' });

    const snapshot = buildHudSnapshot(root, S, { now: NOW });

    const expected = Object.fromEntries(
      snapshot.evidence_expected.map((entry) => [entry.file, entry.expectation]),
    );
    expect(expected['request.md']).toBe('off here');
    expect(expected['clarification.json']).toBe('off here');
    expect(expected['experts.json']).toBe('off here');
  });

  it('ORD-501 full lane: a passing change reads Done in the success colour, with its flags kept apart', () => {
    const root = onboardedRoot();
    const S = 'ses-501';
    const dir = openChange(root, S, 'full', 'ORD-501 csv export');
    for (const stage of [
      'planning',
      'specification',
      'development',
      'review',
      'checks',
      'documentation_sync',
    ]) {
      const proves = ['planning', 'specification', 'review'].includes(stage);
      completeStage(root, S, stage, proves ? `${stage}.json` : undefined);
    }
    writeBundleJson(
      root,
      dir,
      'experts',
      seats([
        'product-owner',
        'application-architect',
        'user-flow-writer',
        'qa-engineer',
        'security-auditor',
        'db-expert',
        'performance-engineer',
      ]),
    );
    writeBundleJson(root, dir, 'specification', { pipeline: { produced: true } });
    const judgedAt = new Date(Date.now() + 60_000).toISOString();
    writeFileSync(
      join(root, featureFilePath(dir, 'evidence')),
      [
        evidenceRow('code-tests-lint', 'pass', judgedAt),
        evidenceRow('mutation-testing', 'inconclusive', judgedAt),
        evidenceRow('spec-review', 'pass', judgedAt),
        evidenceRow('visual-evidence', 'skipped', judgedAt),
      ].join('\n') + '\n',
    );
    writeHudReceipt(
      root,
      S,
      {
        summary: 'Safe to merge',
        receipt: 'receipt',
        gates: [],
        kind: 'pass',
      },
      () => new Date(judgedAt),
    );

    const snapshot = buildHudSnapshot(root, S, { now: NOW });

    expect(snapshot.table?.seats).toHaveLength(7);
    expect(snapshot.table?.skipped).toBe(false);
    expect(snapshot.gates).toEqual([
      {
        name: 'code-tests-lint',
        required: true,
        strength: 'deterministic',
        verdict: 'pass',
        owner: 'work',
      },
      {
        name: 'mutation-testing',
        required: true,
        strength: 'deterministic',
        verdict: 'inconclusive',
        owner: 'work',
      },
      {
        name: 'spec-review',
        required: true,
        strength: 'llm-judged',
        verdict: 'pass',
        owner: 'work',
      },
      {
        name: 'visual-evidence',
        required: false,
        strength: null,
        verdict: 'not-required',
        owner: 'work',
      },
    ]);
    expect(snapshot.flags.some((flag) => flag.id.startsWith('gate:'))).toBe(false);
    expect(snapshot.verdict).toMatchObject({ word: 'Safe to merge', kind: 'pass' });
    expect(snapshot.receipt?.path).toContain(`${S}.receipt.md`);
    expect(snapshot.headline).toMatchObject({
      row: 16,
      text: 'Done',
      tone: 'good',
      rung: 'done',
      gap: 'paqad could not prove tests catch real mutations',
    });
  });

  it('a hand-written spec under the pipeline shows the High Table as skipped (Q11)', () => {
    const root = onboardedRoot();
    const S = 'ses-manual';
    const dir = openChange(root, S, 'graduated', 'ORD-777 manual spec');
    writeBundleJson(root, dir, 'specification', {
      pipeline: { produced: false, manual_reason: 'owner wrote it' },
    });

    const snapshot = buildHudSnapshot(root, S, { now: NOW });

    expect(snapshot.table).toEqual({
      skipped: true,
      met_after_freeze: false,
      seats: [],
      chief: null,
      rulings: null,
      gaps: [],
      questions: null,
      credits: [],
    });
    expect(snapshot.flags.map((flag) => flag.id)).toContain('high-table-skipped');
  });

  it('a fast-lane freeze shows no High Table at all, not a skipped one', () => {
    const root = onboardedRoot();
    const S = 'ses-fast-freeze';
    const dir = openChange(root, S, 'fast', 'ORD-778 fast spec');
    writeBundleJson(root, dir, 'specification', {
      pipeline: { produced: false, skipped: 'fast-lane' },
    });

    const snapshot = buildHudSnapshot(root, S, { now: NOW });

    expect(snapshot.table).toBeNull();
    expect(snapshot.flags.map((flag) => flag.id)).not.toContain('high-table-skipped');
  });

  it('a paused change with nothing active reads paused, with no stages or ship', () => {
    const root = onboardedRoot();
    const S = 'ses-paused';
    writeWorkflowState(root, S, {
      active: { workflow: 'project-question', reason: 'a question' },
      paused: [{ workflow: 'feature-development', lane: 'graduated' }],
    });

    const snapshot = buildHudSnapshot(root, S, { now: NOW });

    expect(snapshot).toMatchObject({
      active: false,
      route: 'project-question',
      lane_reason: 'a question',
      change: null,
      stages: [],
      ship: null,
      tech_debt: null,
      paused: [{ workflow: 'feature-development', lane: 'graduated' }],
    });
    expect(snapshot.headline).toEqual({
      text: 'A change is paused. Say "continue" to pick it up.',
      tone: 'neutral',
    });
  });

  it('lists the tech debt the active change raised, read fresh from the bundle at every build', () => {
    const root = onboardedRoot();
    const S = 'ses-debt';
    const dir = openChange(root, S, 'fast', 'PQD-3 debt');
    expect(buildHudSnapshot(root, S, { now: NOW }).tech_debt).toEqual({ raised: [] });
    const item = raiseTechDebt(
      root,
      {
        title: 'Found it',
        kind: 'bug',
        severity: 'low',
        files: [],
        foundIn: { change: featureChangeKey(dir) },
      },
      NOW(),
      { dirName: dir, sessionId: S },
    );
    expect(buildHudSnapshot(root, S, { now: NOW }).tech_debt).toEqual({
      raised: [{ id: item.id, title: 'Found it', kind: 'bug', severity: 'low' }],
    });
  });

  it('shows one fixed fix-proof claim per proof state, passed only for red then green', () => {
    const root = onboardedRoot();
    const S = 'ses-claims';
    const dir = openChange(root, S, 'fast', 'PQD-4 fix');
    expect(buildHudSnapshot(root, S, { now: NOW }).claims).toEqual([]);
    recordChangeConstants(root, dir, { kind: 'fix' });
    const row = (phase: 'red' | 'green', outcome: FixProofRow['outcome']): FixProofRow => ({
      phase,
      outcome,
      test_file: 't',
      test_id: 'login > empty',
      command: 'x',
      exit_code: 1,
      timed_out: false,
      duration_ms: 1,
      commit: null,
      tree_dirty: null,
      at: NOW().toISOString(),
      reason: outcome,
      output_tail: [],
    });
    const claim = () => buildHudSnapshot(root, S, { now: NOW }).claims[0]!;
    expect(claim()).toEqual({
      kind: 'fix-proof',
      proof: 'none',
      label: 'no proof recorded',
      verdict: 'inconclusive',
      test_id: null,
    });
    const steps: Array<[FixProofRow, string, string, string]> = [
      [
        row('red', 'not-reproduced'),
        'not-reproduced',
        'inconclusive',
        'passed before the fix, so it never reproduced the problem',
      ],
      [row('red', 'red'), 'red', 'inconclusive', 'fails before the fix, no green yet'],
      [
        row('green', 'held'),
        'held',
        'inconclusive',
        'held: the fix broke a check that passed before',
      ],
      [row('green', 'green'), 'red-green', 'pass', 'fails before the fix, passes after'],
    ];
    for (const [next, proof, verdict, label] of steps) {
      appendFixProofRow(root, dir, next);
      expect(claim()).toMatchObject({ proof, verdict, label, test_id: 'login > empty' });
    }
    expect(claim().label).toBe('fails before the fix, passes after');
  });

  it('keeps the rule-stop record across full rebuilds, with and without an active change', () => {
    const root = onboardedRoot();
    const S = 'ses-stop';
    const record = writeRuleStopRecord({
      projectRoot: root,
      sessionId: S,
      rule: 'RL-1',
      title: 'No comments',
      file: 'src/x.ts',
      toolUseId: 'tu_1',
      managed: false,
      now: NOW,
      token: 't1',
    });
    expect(writeHudSnapshot(root, S, { now: NOW }).snapshot.last_block).toEqual(record);
    expect(writeHudSnapshot(root, S, { now: NOW }).snapshot.last_block).toEqual(record);
    openChange(root, S, 'fast', 'PQD-4 stop');
    expect(buildHudSnapshot(root, S, { now: NOW }).last_block).toEqual(record);
    expect(buildHudSnapshot(root, 'ses-other', { now: NOW }).last_block).toBeNull();
  });

  it('two sessions on one checkout each get their own snapshot', () => {
    const root = onboardedRoot();
    writeWorkflowState(root, 'ses-a', { active: { workflow: 'pentest' }, paused: [] });
    writeWorkflowState(root, 'ses-b', { active: null, paused: [] });

    const a = writeHudSnapshot(root, 'ses-a', { now: NOW });
    const b = writeHudSnapshot(root, 'ses-b', { now: NOW });

    expect(a.path).not.toBe(b.path);
    expect(JSON.parse(readFileSync(a.path, 'utf8')).headline.text).toBe('Working on pentest.');
    expect(JSON.parse(readFileSync(b.path, 'utf8')).headline.text).toBe(
      'Ready. No change in progress.',
    );
  });
});

describe('findings kept in the bundle', () => {
  const RULE_FINDING = {
    rule_id: 'no-raw-sql',
    file: 'src/orders/sync.ts',
    line: 42,
    message: 'Use the query builder, not raw SQL.',
    severity: 'high',
  };

  function nearCopy(i: number): DuplicationFinding {
    return {
      file: `src/orders/phone${i}.ts`,
      line_range: { start: 3, end: 14 },
      matched_file: 'src/customers/phone.ts',
      matched_symbol: 'normalizePhone',
      matched_line_range: { start: 8, end: 19 },
      similarity: 0.94,
      matched_callers: 6,
      corroborated: false,
      kind: 'deterministic',
      message: 'near copy',
    };
  }

  function duplicationReport(findings: DuplicationFinding[]): DuplicationReport {
    return {
      schema_version: 1,
      generated_at: '2026-10-18T08:58:00.000Z',
      mode: 'warn',
      similarity_threshold: 0.9,
      min_lines: 8,
      elapsed_ms: 3,
      findings,
      counts: { deterministic: findings.length, heuristic: 0 },
      blocking: false,
    };
  }

  function expectCountsMatchFindings(scan: HudFindingsScan<unknown>): void {
    if (scan.status === 'did not run') {
      expect(scan.total).toBeNull();
      expect(scan.items).toBeNull();
      return;
    }
    expect(scan.items!.length + scan.overflow).toBe(scan.total);
  }

  it('names a rule finding and a near-copy in the snapshot, each raising a flag', () => {
    const root = onboardedRoot();
    const S = 'ses-482-findings';
    openChange(root, S, 'graduated', 'ORD-482 keep copied phone');
    appendRuleRun(root, S, {
      kind: 'findings',
      counts: { deterministic: 1, heuristic: 0, skipped: 0 },
      blocking: true,
      findings: [RULE_FINDING],
    });
    appendDuplicationRun(root, S, duplicationReport([nearCopy(1)]));

    const snapshot = buildHudSnapshot(root, S, { now: NOW });

    expect(snapshot.findings?.rules).toMatchObject({
      status: 'open',
      total: 1,
      blocking: true,
      from_cache: false,
      items: [RULE_FINDING],
      overflow: 0,
    });
    expect(snapshot.findings?.rules.recorded_at).toEqual(expect.any(String));
    expect(snapshot.findings?.near_copies).toMatchObject({
      status: 'open',
      total: 1,
      items: [
        {
          file: 'src/orders/phone1.ts',
          matched_symbol: 'normalizePhone',
          similarity: 0.94,
          matched_callers: 6,
        },
      ],
    });
    expect(snapshot.flags).toEqual(
      expect.arrayContaining([
        { id: 'rule-findings', text: '1 rule finding is open.' },
        { id: 'near-copies', text: '1 near-copy of existing code is open.' },
      ]),
    );
    expectCountsMatchFindings(snapshot.findings!.rules);
    expectCountsMatchFindings(snapshot.findings!.near_copies);
  });

  it('shows the cap and the overflow, and the count only in a flag', () => {
    const root = onboardedRoot();
    const S = 'ses-501-findings';
    openChange(root, S, 'full', 'ORD-501 loyalty points');
    const many = Array.from({ length: BUNDLE_FINDINGS_CAP + 2 }, (_, i) => ({
      ...RULE_FINDING,
      line: i + 1,
    }));
    appendRuleRun(root, S, {
      kind: 'findings',
      counts: { deterministic: 0, heuristic: many.length, skipped: 0 },
      blocking: false,
      findings: many,
      from_cache: true,
    });
    const copies = Array.from({ length: BUNDLE_FINDINGS_CAP + 1 }, (_, i) => nearCopy(i));
    appendDuplicationRun(root, S, duplicationReport(copies));

    const snapshot = buildHudSnapshot(root, S, { now: NOW });

    expect(snapshot.findings?.rules.items).toHaveLength(BUNDLE_FINDINGS_CAP);
    expect(snapshot.findings?.rules).toMatchObject({ overflow: 2, from_cache: true, total: 52 });
    expect(snapshot.findings?.near_copies).toMatchObject({ overflow: 1, total: 51 });
    expect(snapshot.flags.filter((flag) => /open\.$/.test(flag.text))).toEqual([
      { id: 'near-copies', text: '51 near-copies of existing code are open.' },
    ]);
    expectCountsMatchFindings(snapshot.findings!.rules);
    expectCountsMatchFindings(snapshot.findings!.near_copies);
  });

  it('reads "did not run" for a scan with no row, never clean', () => {
    const root = onboardedRoot();
    const S = 'ses-490-findings';
    openChange(root, S, 'fast', 'ORD-490 copy fix');
    expect(buildHudSnapshot(root, S, { now: NOW }).findings).toBeNull();

    appendRuleRun(root, S, { kind: 'drift', counts: { 'RS-X': 1 }, blocking: false });
    appendDuplicationRun(root, S, duplicationReport([]));
    const snapshot = buildHudSnapshot(root, S, { now: NOW });

    expect(snapshot.findings?.rules).toEqual({
      status: 'did not run',
      total: null,
      counts: null,
      blocking: false,
      from_cache: false,
      items: null,
      overflow: 0,
      recorded_at: null,
    });
    expect(snapshot.findings?.near_copies).toMatchObject({ status: 'clean', total: 0, items: [] });
    expect(snapshot.flags.map((flag) => flag.id)).not.toContain('rule-findings');
    expect(snapshot.flags.map((flag) => flag.id)).not.toContain('near-copies');
    expectCountsMatchFindings(snapshot.findings!.rules);
    expectCountsMatchFindings(snapshot.findings!.near_copies);
  });

  it('keeps an older row without findings as counts only, with no items to show', () => {
    const root = onboardedRoot();
    const S = 'ses-old-row';
    openChange(root, S, 'fast', 'ORD-470 older row');
    appendRuleRun(root, S, { kind: 'findings', counts: {}, blocking: false });

    const snapshot = buildHudSnapshot(root, S, { now: NOW });

    expect(snapshot.findings?.rules).toMatchObject({ status: 'clean', total: 0, items: null });
    expect(snapshot.findings?.near_copies.status).toBe('did not run');
  });
});

describe('computeHudFlags findings', () => {
  it('raises no findings flag when the input has none', () => {
    const flags = computeHudFlags({
      stages: [],
      gates: [],
      rulesRecorded: true,
      tableSkipped: false,
      isolationStatus: 'not-applicable',
      isolatedStages: 0,
    });
    expect(flags).toEqual([]);
  });
});

describe('what ships on the HUD', () => {
  const quiet = {
    stages: [],
    gates: [],
    rulesRecorded: true,
    tableSkipped: false,
    isolationStatus: 'not-applicable',
    isolatedStages: 0,
  };
  const group = (count: number, tickets: string[] = []) => ({
    count,
    tickets,
    merges: 0,
    untagged: count - tickets.length,
  });

  it('AC-10: earlier work on the branch raises no flag at all', () => {
    const shared = computeHudFlags({
      ...quiet,
      commitSplit: {
        state: 'known',
        reason: null,
        base_commit: 'b',
        own: group(3, ['ORD-482']),
        inherited: group(73, ['ORD-470', 'ORD-471']),
      },
    });
    expect(shared).toEqual([]);
    const untaggedOnly = computeHudFlags({
      ...quiet,
      commitSplit: {
        state: 'known',
        reason: null,
        base_commit: 'b',
        own: group(3, ['ORD-482']),
        inherited: group(4),
      },
    });
    expect(untaggedOnly).toEqual([]);
    const clean = computeHudFlags({
      ...quiet,
      commitSplit: {
        state: 'known',
        reason: null,
        base_commit: 'b',
        own: group(3),
        inherited: group(0),
      },
    });
    expect(clean).toEqual([]);
    const unknown = computeHudFlags({
      ...quiet,
      commitSplit: {
        state: 'unknown',
        reason: 'detached HEAD',
        base_commit: null,
        own: null,
        inherited: null,
      },
    });
    expect(unknown).toEqual([]);
  });

  it('fills ship push, PR, CI, own and inherited from delivery.json', () => {
    const root = onboardedRoot();
    const dir = openChange(root, 'ses-ship', 'full', 'ORD-482 matcher');
    writeFeatureDelivery(root, dir, {
      ...readFeatureDelivery(root, dir),
      commit_split: {
        state: 'known',
        reason: null,
        base_commit: 'b',
        own: group(3, ['ORD-482']),
        inherited: group(73, ['ORD-470']),
        own_shas: ['s'],
        inherited_shas: ['i1', 'i2'],
      },
    });
    recordShip(
      root,
      dir,
      {
        push: { state: 'pushed', branch: 'feat/ORD-470-x', sha: 's' },
        pr: {
          number: 9,
          url: 'https://example.test/pull/9',
          draft: false,
          state: 'open',
          head_sha: 's',
        },
        ci: { sha: 's', state: 'pending', done: 3, total: 7, reason: null, source: 'stop-check' },
      },
      NOW().toISOString(),
    );
    const snapshot = buildHudSnapshot(root, 'ses-ship', { now: NOW });
    expect(snapshot.ship).toMatchObject({
      push: { state: 'pushed' },
      pr: { number: 9, draft: false },
      ci: { state: 'pending', done: 3, total: 7 },
      own: { count: 3 },
      inherited: { count: 73, tickets: ['ORD-470'] },
      inherited_count: 2,
      pr_state: 'open',
      ci_read_at: NOW().toISOString(),
      all_green: false,
      merged: false,
    });
    expect(snapshot.flags.map((flag) => flag.id)).not.toContain('branch:shared');
  });
});

describe('ship honesty', () => {
  afterEach(cleanupScopeFixtures);
  const S = 'ses-ship-honest';
  const group = (count: number, tickets: string[] = []) => ({
    count,
    tickets,
    merges: 0,
    untagged: count - tickets.length,
  });

  function shipOn(delivery: Partial<DeliveryRecord>) {
    return buildShip({
      schema_version: 2,
      doc_type: 'paqad.delivery',
      commits: [
        { sha: 'own-sha-1234567', subject: 'feat: mine' },
        { sha: 'old-sha-1234567', subject: 'chore: before' },
      ],
      head_sha: null,
      merge_commit: null,
      commit_split: {
        state: 'known',
        reason: null,
        base_commit: 'b',
        own: group(1, []),
        inherited: group(1, []),
        own_shas: ['own-sha-1234567'],
        inherited_shas: ['old-sha-1234567'],
      },
      ...delivery,
    });
  }

  const at = '2026-10-18T09:00:00.000Z';
  const openPr = {
    number: 12,
    url: 'https://example.test/pull/12',
    draft: false,
    state: 'open' as const,
    head_sha: 'own-sha-1234567',
    at,
  };

  it('a merge commit on main never lights Merge; only a merged PR does', () => {
    expect(shipOn({ merge_commit: 'release-sha', pr: openPr }).merged).toBe(false);
    expect(shipOn({ merge_commit: 'release-sha', pr: { ...openPr, state: null } }).merged).toBe(
      false,
    );
    expect(shipOn({ merge_commit: 'release-sha' }).merged).toBe(false);
    expect(shipOn({ pr: { ...openPr, state: 'merged' } })).toMatchObject({
      merged: true,
      pr_state: 'merged',
    });
  });

  it('a PR whose head is not one of this change commits is not shown', () => {
    const ship = shipOn({ pr: { ...openPr, head_sha: 'someone-else', state: 'merged' } });
    expect(ship).toMatchObject({ pr: null, pr_state: null, merged: false });
    expect(shipOn({ pr: { ...openPr, head_sha: null } }).pr).toBeNull();
  });

  it('a PR merged with a merge commit still reads merged once the base holds the branch', () => {
    const afterMerge = {
      commit_split: {
        state: 'known' as const,
        reason: null,
        base_commit: 'b',
        own: group(0, []),
        inherited: group(0, []),
        own_shas: [],
        inherited_shas: [],
      },
    };
    expect(shipOn({ ...afterMerge, pr: { ...openPr, state: 'merged' } })).toMatchObject({
      pr: { number: 12 },
      pr_state: 'merged',
      merged: true,
    });
    expect(shipOn({ ...afterMerge, pr: openPr })).toMatchObject({ pr: null, merged: false });
    expect(
      shipOn({ pr: { ...openPr, head_sha: 'old-sha-1234567', state: 'merged' } }),
    ).toMatchObject({ pr: null, merged: false });
  });

  it('a legacy PR saved with no state and no head reads unknown, never merged', () => {
    const legacy = { number: 12, url: 'https://example.test/pull/12', draft: false, at };
    expect(shipOn({ pr: legacy })).toMatchObject({
      pr: { number: 12 },
      pr_state: null,
      merged: false,
      all_green: false,
    });
  });

  it('a PR closed without merging keeps Merge dark', () => {
    expect(shipOn({ pr: { ...openPr, state: 'closed' } })).toMatchObject({
      pr_state: 'closed',
      merged: false,
      all_green: false,
    });
  });

  it('a pass read against an older head reads pending, never all green', () => {
    const ci = {
      sha: 'older-head',
      state: 'pass' as const,
      done: 6,
      total: 6,
      reason: null,
      source: 'stop-check' as const,
      at,
    };
    expect(shipOn({ pr: openPr, ci })).toMatchObject({
      ci: { state: 'pending' },
      all_green: false,
      ci_read_at: at,
    });
    const pushedLater = {
      state: 'pushed' as const,
      branch: 'feat/x',
      sha: 'newer-push',
      at: '2026-10-18T10:00:00.000Z',
    };
    expect(
      shipOn({ pr: { ...openPr, head_sha: null }, push: pushedLater, ci: { ...ci, sha: 'own' } }).ci
        ?.state,
    ).toBe('pending');
    const current = shipOn({ pr: openPr, ci: { ...ci, sha: 'own-sha-1234567' } });
    expect(current).toMatchObject({ all_green: true, ci: { state: 'pass' } });
  });

  it('a legacy split without shas falls back to the own count with own unknown', () => {
    const legacy = shipOn({
      commit_split: {
        state: 'known',
        reason: null,
        base_commit: 'b',
        own: group(4, []),
        inherited: group(0, []),
      },
    });
    expect(legacy.commits).toBe(4);
    expect(legacy.commit_list.map((commit) => commit.own)).toEqual([null, null]);
    expect(shipOn({ commit_split: null }).commits).toBe(0);
  });

  it('a commit already on the branch at change start is listed, never counted', () => {
    const root = repoRoot();
    checkout(root, 'feat/inherit', true);
    const before = commit(root, 'before.txt', 'chore: already here');
    const dir = openChangeHere(root, S);
    runStage(root, S, 'planning');
    reconcileDeliveryFromGit(root, dir, new Date().toISOString());

    const ship = buildHudSnapshot(root, S).ship!;

    expect(ship.commits).toBe(0);
    expect(ship.commit_list).toEqual([
      { sha: before.slice(0, 7), subject: 'chore: already here', own: false },
    ]);
    expect(ship.inherited_count).toBe(1);
  });

  it('a release commit on main stamped as the merge commit does not read merged', () => {
    const root = repoRoot();
    checkout(root, 'feat/release', true);
    const dir = openChangeHere(root, S);
    runStage(root, S, 'development');
    commit(root, 'mine.txt', 'feat: mine');
    reconcileDeliveryFromGit(root, dir, new Date().toISOString());
    stampMergeCommit(root, dir, 'release-commit-on-main', new Date().toISOString());

    const ship = buildHudSnapshot(root, S).ship!;

    expect(ship).toMatchObject({
      commits: 1,
      merged: false,
      pr: null,
      merge_commit: 'release-commit-on-main',
    });
  });
});

describe('computeHudHeadline', () => {
  const base = {
    route: 'feature-development',
    active: true,
    pendingDecisions: 0,
    flags: [],
    paused: 0,
  };
  const stage = (s: string, state: string, mandatory = true) => ({
    stage: s,
    state,
    mandatory,
    started_at: null,
    ended_at: null,
    duration_ms: null,
    duration_unreliable: false,
    agent: null,
    proof_file: null,
  });

  it('names the next stage after the last one done, then waits for the verdict', () => {
    expect(
      computeHudHeadline({
        ...base,
        stages: [stage('planning', 'complete'), stage('specification', 'missing')],
        verdict: null,
      }),
    ).toMatchObject({ row: 18, text: 'Plan done. Next: Spec', tone: 'neutral' });
    expect(
      computeHudHeadline({ ...base, stages: [stage('specification', 'missing')], verdict: null }),
    ).toMatchObject({ row: 19, text: 'Next: Spec', tone: 'neutral' });
    expect(
      computeHudHeadline({ ...base, stages: [stage('planning', 'complete')], verdict: null }),
    ).toMatchObject({ row: 20, text: 'Every stage is recorded. Waiting for the verdict.' });
  });

  it('colours the verdict: red on a fail, amber on Inconclusive, green only on a rung', () => {
    const verdict = (kind: 'pass' | 'fail' | 'inconclusive', word: string) => ({
      schema: 'paqad.hud-verdict/1' as const,
      session_id: 's',
      word,
      kind,
      passed: kind === 'pass',
      reasons: [],
      written_at: 'x',
    });
    const stages = [stage('planning', 'complete')];
    expect(
      computeHudHeadline({
        ...base,
        stages,
        verdict: verdict('fail', 'Needs your attention'),
        gates: [
          {
            name: 'code-tests-lint',
            required: true,
            strength: 'deterministic',
            verdict: 'fail',
            owner: 'work',
          },
        ],
      }).tone,
    ).toBe('bad');
    expect(
      computeHudHeadline({ ...base, stages, verdict: verdict('inconclusive', 'Inconclusive') })
        .tone,
    ).toBe('warn');
    expect(
      computeHudHeadline({
        ...base,
        stages,
        verdict: verdict('pass', 'Safe to merge'),
        checks: 'green',
        ladder: { rung: 'done', ci: null, ci_failed: false, uncommitted: false },
      }),
    ).toMatchObject({ text: 'Done', tone: 'good' });
  });

  it('reads Ready with no route, and Working on a non-feature route', () => {
    const idle = { ...base, active: false, stages: [], verdict: null };
    expect(computeHudHeadline({ ...idle, route: null }).text).toBe('Ready. No change in progress.');
    expect(computeHudHeadline({ ...idle, route: 'no-workflow' }).text).toBe(
      'Ready. No change in progress.',
    );
    expect(computeHudHeadline({ ...idle, route: 'codebase-health' }).text).toBe(
      'Working on codebase health.',
    );
  });
});

describe('refreshHudSnapshot stand-downs (decision 5)', () => {
  it('writes nothing in a project that was never onboarded', () => {
    const root = mkdtempSync(join(tmpdir(), 'paqad-hud-unonboarded-'));
    roots.push(root);
    expect(refreshHudSnapshot(root, 'ses', 'test')).toBeNull();
    expect(() => readFileSync(hudSnapshotPath(root, 'ses'))).toThrow();
  });

  it('writes nothing while paqad is disabled', () => {
    const root = onboardedRoot();
    expect(refreshHudSnapshot(root, 'ses', 'test', { PAQAD_DISABLED: '1' })).toBeNull();
  });

  it('writes the snapshot in an onboarded, enabled project', () => {
    const root = onboardedRoot();
    const path = refreshHudSnapshot(root, 'ses', 'test', {});
    expect(path).toBe(hudSnapshotPath(root, 'ses'));
    expect(JSON.parse(readFileSync(path!, 'utf8')).schema).toBe(HUD_SNAPSHOT_SCHEMA);
  });

  it('a failed write is logged, never thrown (guardrail rule 3)', () => {
    const root = onboardedRoot();
    mkdirSync(hudSnapshotPath(root, 'ses'), { recursive: true });
    expect(writeHudSnapshotSafe(root, 'ses', 'test')).toBeNull();
    expect(readFileSync(join(root, '.paqad/logs/hook-failures.log'), 'utf8')).toContain(
      'hud-snapshot (test)',
    );
  });

  it('AC-74: refreshes after every decision command and the verbs that move a change', () => {
    for (const verb of [
      'decision create',
      'decision score',
      'decision improve',
      'decision adjudicate',
      'decision resolve',
      'decision auto',
      'decision overrule',
      'decision suggest',
      'spec choices record',
      'spec choices brief',
      'rules load',
      'rules override',
      'spec pipeline experts notes',
      'stage',
      'deliver',
      'delivery-link commit',
      'debt add',
      'debt close',
    ]) {
      expect(isHudRefreshVerb(verb)).toBe(true);
    }
    for (const verb of [
      'status',
      'spec choices brief',
      'rules compile',
      'delivery',
      'spec pipeline start',
      'debt list',
    ]) {
      expect(isHudRefreshVerb(verb)).toBe(false);
    }
  });
});

describe('the live High Table on the snapshot', () => {
  const at = (iso: string) => () => new Date(iso);
  const SEAT_TOKENS = {
    input: 5,
    output: 430,
    cache_read: 16000,
    cache_write: 7600,
    cache_write_5m: 7600,
    cache_write_1h: 0,
    total: 24035,
  };

  function recordTable(root: string, S: string, dir: string, lateRole?: string): void {
    const opts = (iso: string) => ({ sessionId: S, now: at(iso) });
    recordSeatedRows(
      root,
      dir,
      [
        {
          role: 'qa-engineer',
          reason: 'tests',
          origin: 'standing',
          budget_tokens: 4000,
          clamped: true,
        },
        {
          role: 'security-auditor',
          reason: 'exports pii',
          origin: 'on-call',
          budget_tokens: 6000,
          clamped: false,
        },
      ],
      opts('2026-10-18T08:00:00.000Z'),
    );
    recordWritingRow(root, dir, 'qa-engineer', opts('2026-10-18T08:01:00.000Z'));
    recordWritingRow(root, dir, 'security-auditor', opts('2026-10-18T08:01:05.000Z'));
    recordDoneRow(
      root,
      dir,
      { role: 'qa-engineer', findings: 2, tokens_estimate: 900 },
      opts('2026-10-18T08:03:00.000Z'),
    );
    recordDoneRow(
      root,
      dir,
      { role: 'security-auditor', findings: 1, tokens_estimate: 1100 },
      opts(
        lateRole === 'security-auditor' ? '2026-10-18T08:30:00.000Z' : '2026-10-18T08:04:00.000Z',
      ),
    );
    appendHighTableRow(
      root,
      dir,
      {
        event: 'usage',
        role: 'qa-engineer',
        agent_id: 'a1',
        tokens: SEAT_TOKENS,
        tokens_label: 'exact',
      },
      opts('2026-10-18T08:03:01.000Z'),
    );
  }

  it('folds seats, the chief, rulings, gaps, questions and spec-line credits from the records', () => {
    const root = onboardedRoot();
    const S = 'ses-table-live';
    const dir = openChange(root, S, 'full', 'ORD-501 csv export');
    recordTable(root, S, dir);
    recordWritingRow(root, dir, CHIEF_ROLE, { sessionId: S, now: at('2026-10-18T08:05:00.000Z') });
    recordDoneRow(
      root,
      dir,
      { role: CHIEF_ROLE, findings: null, tokens_estimate: 3000 },
      { sessionId: S, now: at('2026-10-18T08:07:00.000Z') },
    );
    writeBundleJson(root, dir, 'experts', {
      roster: [
        {
          role: 'qa-engineer',
          reason: 'tests',
          origin: 'standing',
          budget_tokens: 4000,
          tokens_used: 900,
        },
        {
          role: 'security-auditor',
          reason: 'exports pii',
          origin: 'on-call',
          budget_tokens: 6000,
          tokens_used: 1100,
        },
      ],
      findings: [
        { id: 'EX-qa-engineer-1', role: 'qa-engineer', target: 'export', claim: 'test empty' },
        { id: 'EX-qa-engineer-2', role: 'qa-engineer', target: 'export', claim: 'test large' },
        {
          id: 'EX-security-auditor-1',
          role: 'security-auditor',
          target: 'email',
          claim: 'mask it',
        },
      ],
      synthesis: {
        verdict: 'proceed',
        accepted: ['EX-qa-engineer-1', 'EX-security-auditor-1'],
        declined: [{ id: 'EX-qa-engineer-2', reason: 'out of scope' }],
        conflicts: [
          { target: 'Customer email in the export', recommendation: 'mask', rationale: 'pii' },
        ],
        renames: [{ id: 'EX-qa-engineer-1', target: 'CSV export' }],
        gaps: [
          {
            area: 'retention',
            why_it_matters: 'files linger',
            question: { business_text: 'How long do exports stay?' },
          },
        ],
        tokens: 3000,
      },
    });
    writeBundleJson(root, dir, 'clarification', {
      questions: {
        asked: [{}],
        auto_answered: [{ question: 'Which format?', answer: 'CSV', source: 'D-01J1' }],
        counts: { asked: 1, answered: 1, auto_answered: 1, deferred: 0 },
      },
    });
    writeBundleJson(root, dir, 'specification', {
      frozen: { frozen_at: '2026-10-18T08:10:00.000Z' },
      pipeline: { produced: true },
      trace: {
        'FR-1': 'EX-qa-engineer-1',
        'FR-2': 'EX-security-auditor-1, EX-qa-engineer-2',
        'FR-3': 'task.steps.s2',
      },
    });

    const table = buildHudSnapshot(root, S, { now: NOW }).table!;

    expect(table.skipped).toBe(false);
    expect(table.met_after_freeze).toBe(false);
    expect(table.seats.map((seat) => seat.role)).toEqual(['qa-engineer', 'security-auditor']);
    expect(table.seats[0]).toEqual({
      role: 'qa-engineer',
      reason: 'tests',
      origin: 'standing',
      state: 'done',
      seated_at: '2026-10-18T08:00:00.000Z',
      started_at: '2026-10-18T08:01:00.000Z',
      done_at: '2026-10-18T08:03:00.000Z',
      budget_tokens: 4000,
      clamped: true,
      tokens_estimate: 900,
      tokens: { input: 5, output: 430, cache_read: 16000, cache_write: 7600, total: 24035 },
      tokens_exact: true,
      findings: 2,
      late: false,
      track_record: null,
    });
    expect(table.seats[1]).toMatchObject({
      tokens: null,
      tokens_exact: false,
      tokens_estimate: 1100,
    });
    expect(table.chief).toMatchObject({
      role: CHIEF_ROLE,
      state: 'done',
      budget_tokens: 10000,
      started_at: '2026-10-18T08:05:00.000Z',
      done_at: '2026-10-18T08:07:00.000Z',
      tokens_estimate: 3000,
      verdict: 'proceed',
    });
    expect(table.rulings).toEqual({
      accepted: ['EX-qa-engineer-1', 'EX-security-auditor-1'],
      declined: [{ id: 'EX-qa-engineer-2', reason: 'out of scope' }],
      conflicts: [
        { target: 'Customer email in the export', recommendation: 'mask', rationale: 'pii' },
      ],
      merged: [],
      renames: [{ id: 'EX-qa-engineer-1', target: 'CSV export' }],
      settled: [],
    });
    expect(table.gaps).toEqual([
      { area: 'retention', why_it_matters: 'files linger', question: 'How long do exports stay?' },
    ]);
    expect(table.questions).toEqual({
      asked: 1,
      auto_answered: [{ question: 'Which format?', source: 'D-01J1' }],
    });
    expect(table.credits).toEqual([
      { line: 'FR-1', roles: ['qa-engineer'] },
      { line: 'FR-2', roles: ['security-auditor', 'qa-engineer'] },
    ]);
  });

  it('a done row after the freeze flags the table late, marks that seat, and credits no spec line', () => {
    const root = onboardedRoot();
    const S = 'ses-table-late';
    const dir = openChange(root, S, 'full', 'ORD-501 late table');
    recordTable(root, S, dir, 'security-auditor');
    writeBundleJson(root, dir, 'specification', {
      frozen: { frozen_at: '2026-10-18T08:10:00.000Z' },
      pipeline: { produced: true },
      trace: { 'FR-1': 'EX-security-auditor-1' },
    });

    const snapshot = buildHudSnapshot(root, S, { now: NOW });

    expect(snapshot.table?.met_after_freeze).toBe(true);
    expect(snapshot.table?.seats.find((seat) => seat.role === 'security-auditor')?.late).toBe(true);
    expect(snapshot.table?.seats.find((seat) => seat.role === 'qa-engineer')?.late).toBe(false);
    expect(snapshot.table?.credits).toEqual([]);
    expect(snapshot.flags.map((flag) => flag.id)).toContain('high-table-late');
  });

  it('a table that met before the freeze raises no late flag, and a spec not frozen yet is never late', () => {
    const root = onboardedRoot();
    const S = 'ses-table-ontime';
    const dir = openChange(root, S, 'full', 'ORD-501 on time');
    recordTable(root, S, dir);

    const snapshot = buildHudSnapshot(root, S, { now: NOW });

    expect(snapshot.table?.met_after_freeze).toBe(false);
    expect(snapshot.table?.chief).toMatchObject({ state: 'seated', verdict: null });
    expect(snapshot.table?.rulings).toBeNull();
    expect(snapshot.flags.map((flag) => flag.id)).not.toContain('high-table-late');
  });

  function priorRun(
    root: string,
    dir: string,
    notes: Array<{ role: string; findings: number; tokens: number }>,
    credited: string[],
  ): void {
    writeExpertRoster(
      root,
      dir,
      notes.map((note) => ({
        role: note.role as never,
        reason: 'r',
        lens: 'lens',
        budget_tokens: 4000,
        grounding_truncated: false,
        brief_hash: 'h',
        tokens_used: null,
        origin: 'standing',
      })),
    );
    writeExpertNotes(root, dir, {
      notes: notes.map((note) => ({
        role: note.role as never,
        findings: Array.from({ length: note.findings }, (_, i) => ({
          id: `EX-${note.role}-${i + 1}`,
          target: 't',
          claim: 'c',
        })),
        ...qaVerdictsFor(note.role),
      })),
      tokens: Object.fromEntries(notes.map((note) => [note.role, note.tokens])),
    });
    writeExpertSynthesis(root, dir, {
      verdict: 'ready',
      accepted: [],
      declined: [],
      conflicts: [],
      gaps: [],
      questions: [],
      tokens: 700,
    });
    writeBundleJson(root, dir, 'specification', {
      pipeline: { produced: true, outcome: 'freeze' },
      trace: Object.fromEntries(credited.map((id, i) => [`FR-${i + 1}`, id])),
    });
  }

  it('each seat carries its track record from the OTHER bundles, null with no history', () => {
    const root = onboardedRoot();
    const S = 'ses-table-record';
    const dir = openChange(root, S, 'full', 'ORD-501 csv export');
    writeBundleJson(root, dir, 'experts', seats(['qa-engineer', 'db-expert', 'security-auditor']));
    priorRun(
      root,
      '470-contacts-01JABCDEFGHJKMNPQRSTVWXYZ1',
      [
        { role: 'qa-engineer', findings: 0, tokens: 1000 },
        { role: 'db-expert', findings: 1, tokens: 3000 },
      ],
      ['EX-db-expert-1'],
    );
    priorRun(
      root,
      '480-invoices-01JABCDEFGHJKMNPQRSTVWXYZ2',
      [{ role: 'qa-engineer', findings: 2, tokens: 2000 }],
      ['EX-qa-engineer-1'],
    );

    const table = buildHudSnapshot(root, S, { now: NOW }).table!;
    const record = (role: string) => table.seats.find((seat) => seat.role === role)?.track_record;
    expect(record('qa-engineer')).toEqual({
      changes: 2,
      changed_spec: 1,
      empty: 1,
      avg_tokens: 1500,
    });
    expect(record('db-expert')).toEqual({
      changes: 1,
      changed_spec: 1,
      empty: 0,
      avg_tokens: 3000,
    });
    expect(record('security-auditor')).toBeNull();
    expect(table.chief).toBeNull();
  });

  it('the active change never counts toward its own track record', () => {
    const root = onboardedRoot();
    const S = 'ses-table-record-self';
    const dir = openChange(root, S, 'full', 'ORD-501 csv export');
    priorRun(root, dir, [{ role: 'qa-engineer', findings: 1, tokens: 900 }], ['EX-qa-engineer-1']);
    const table = buildHudSnapshot(root, S, { now: NOW }).table!;
    expect(table.seats[0]).toMatchObject({ role: 'qa-engineer', track_record: null });
  });

  it('the fast lane has no High Table even when rows exist (decision 12)', () => {
    const root = onboardedRoot();
    const S = 'ses-table-fast';
    const dir = openChange(root, S, 'fast', 'ORD-490 typo');
    recordTable(root, S, dir);

    expect(buildHudSnapshot(root, S, { now: NOW }).table).toBeNull();
  });
});

describe('AC-27: the gate list before Checks', () => {
  it('names every catalog gate in run order, before a change opens and while one is open', () => {
    const root = onboardedRoot();
    const S = 'ses-gates-expected';
    persistLedgerSessionId(root, S);
    const idle = buildHudSnapshot(root, S, { now: NOW });
    expect(idle.gates_expected).toEqual([...VERIFICATION_GATES]);
    openChange(root, S, 'full', 'ORD-501 csv export');
    const open = buildHudSnapshot(root, S, { now: NOW });
    expect(open.gates_expected).toEqual([...VERIFICATION_GATES]);
    expect(open.gates_expected[0]).toBe('change-completeness');
    expect(open.gates_expected.at(-1)).toBe('duplication');
  });

  it('expects only the gates whose stage is on a fast lane', () => {
    const root = onboardedRoot();
    const S = 'ses-gates-fast';
    persistLedgerSessionId(root, S);
    openChange(root, S, 'fast', 'ORD-490 typo');
    const expected = buildHudSnapshot(root, S, { now: NOW }).gates_expected;
    expect(expected).toContain('code-tests-lint');
    expect(expected).not.toContain('spec-review');
    expect(expected).not.toContain('implementation-review');
    expect(expected).not.toContain('documentation-freshness');
  });
});

describe('AC-11: decisions belong to a change only when the packet names it', () => {
  it('keeps the 6 tagged packets and drops the 35 untagged ones', () => {
    const root = onboardedRoot();
    const S = 'ses-decisions-scope';
    const dir = openChange(root, S, 'full', 'ORD-511 scoped decisions');
    const decide = (title: string, change?: string) =>
      createPendingDecision(root, {
        category: 'spec.question',
        title,
        context: 'context',
        options: [
          { option_key: 'a', label: 'A' },
          { option_key: 'b', label: 'B' },
        ],
        ...(change ? { change } : {}),
      });
    for (let index = 0; index < 35; index += 1) decide(`old work ${index}`);
    for (let index = 0; index < 6; index += 1)
      decide(`this change ${index}`, featureChangeKey(dir));

    const snapshot = buildHudSnapshot(root, S, { now: NOW });
    expect(snapshot.decisions.pending.length + snapshot.decisions.resolved).toBe(6);
    expect(snapshot.decisions.pending.every((entry) => !entry.question.startsWith('old'))).toBe(
      true,
    );
    const opened = snapshot.timeline.filter((entry) => entry.kind === 'decision_opened');
    expect(opened).toHaveLength(6);
    expect(opened.every((entry) => typeof entry.decision === 'string')).toBe(true);
  });

  it('an untagged pending packet never raises the waiting-decisions headline', () => {
    const root = onboardedRoot();
    const S = 'ses-decisions-untagged';
    openChange(root, S, 'full', 'ORD-512 no decisions');
    createPendingDecision(root, {
      category: 'spec.question',
      title: 'Old question',
      context: 'context',
      options: [
        { option_key: 'a', label: 'A' },
        { option_key: 'b', label: 'B' },
      ],
    });
    const snapshot = buildHudSnapshot(root, S, { now: NOW });
    expect(snapshot.decisions.pending).toEqual([]);
    expect(snapshot.headline.text).not.toMatch(/waiting for you/i);
  });
});

describe('the snapshot carries the run of each stage', () => {
  it('AC-78: adds the run and a note when the last ledger line was cut, and keeps every stage', () => {
    const session = 'ses_run';
    const root = onboardedRoot();
    const dir = openChange(root, session, 'full', '12 run line');
    appendFeatureStageRow(root, session, dir, { kind: 'stage_start', stage: 'review' });
    appendFeatureStageRow(root, session, dir, {
      kind: 'stage-agent',
      stage: 'review',
      event_status: 'completed',
      agent_id: 'a1',
      tokens_used: 10,
      tokens_not_recarried: 1,
      estimate: true,
      report_status: 'DONE',
      report_stated: true,
      report_source: 'handback',
      api_turns: 44,
    });
    const before = buildHudSnapshot(root, session);
    expect(before.ledger_note).toBeUndefined();
    const review = before.proof?.find((entry) => entry.stage === 'review');
    expect(review?.run?.line).toContain('DONE · 44 turns');
    appendFileSync(join(root, featureFilePath(dir, 'stageEvidence')), '{"cut');
    const after = buildHudSnapshot(root, session);
    expect(after.ledger_note).toContain('cut');
    expect(after.proof?.find((entry) => entry.stage === 'review')?.state).toBe(review?.state);
  });
});
