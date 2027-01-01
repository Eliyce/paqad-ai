import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { PATHS } from '@/core/constants/paths.js';
import { hudReceiptPath, hudSnapshotPath, hudVerdictPath, writeFileAtomic } from '@/hud/files.js';
import { writeHudReceipt } from '@/hud/receipt-file.js';
import type { RepositoryVerificationVerdict } from '@/verification/repository/verdict.js';

describe('HUD files', () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'paqad-hud-files-'));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('keeps every HUD file inside the session HUD dir, whatever the session id holds', () => {
    const dir = join(root, PATHS.HUD_DIR);
    expect(hudSnapshotPath(root, 'abc-123')).toBe(join(dir, 'abc-123.json'));
    expect(hudSnapshotPath(root, '../../etc/passwd')).toBe(join(dir, '__.._etc_passwd.json'));
    expect(hudSnapshotPath(root, '..')).toBe(join(dir, '_.json'));
    expect(hudSnapshotPath(root, '')).toBe(join(dir, 'unknown.json'));
  });

  it('writes atomically and leaves no temp file behind on failure', () => {
    const target = join(root, 'a', 'b.json');
    writeFileAtomic(target, 'one');
    expect(readFileSync(target, 'utf8')).toBe('one');

    const blocked = join(root, 'blocked');
    mkdirSync(join(blocked, 'x.json'), { recursive: true });
    expect(() => writeFileAtomic(join(blocked, 'x.json'), 'two')).toThrow();
    expect(readdirSync(blocked)).toEqual(['x.json']);
  });
});

const DECISION_ID = 'D-01MB8AZ1B55A6VAWM2EP3G2ZZR';

describe('writeHudReceipt', () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'paqad-hud-receipt-'));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('falls back to the summary and derives the kind when the verdict carries neither', () => {
    const written = writeHudReceipt(
      root,
      'ses-1',
      {
        summary: '**▸ paqad** · Needs your attention',
        gates: [
          { gate: 'code-tests-lint', status: 'inconclusive', detail: 'x', remediation: null },
          { gate: 'stage-evidence', status: 'fail', detail: 'y', remediation: null },
          { gate: 'rules-loaded', status: 'pass', detail: 'z', remediation: null },
        ],
      },
      () => new Date('2026-10-18T00:00:00.000Z'),
    );

    expect(readFileSync(written!.receiptPath, 'utf8')).toBe('**▸ paqad** · Needs your attention\n');
    expect(written!.verdict).toEqual({
      schema: 'paqad.hud-verdict/1',
      session_id: 'ses-1',
      change: null,
      word: 'Needs your attention',
      kind: 'fail',
      passed: false,
      reasons: ['stage-evidence: y', 'code-tests-lint: x'],
      work_kind: 'inconclusive',
      work_reasons: ['code-tests-lint: x'],
      record_gaps: ['paqad could not record every stage of this change'],
      written_at: '2026-10-18T00:00:00.000Z',
    });
    expect(existsSync(written!.verdictPath)).toBe(true);
  });

  it('uses the kind the verification already decided', () => {
    const written = writeHudReceipt(root, 'ses-2', {
      summary: 's',
      receipt: 'r',
      gates: [],
      kind: 'inconclusive',
    });
    expect(written!.verdict).toMatchObject({ word: 'Inconclusive', passed: false, reasons: [] });
  });

  it('AC-1: writes the change the verification judged, not the pointer read after the close', () => {
    const written = writeHudReceipt(root, 'ses-judged', {
      summary: 's',
      gates: [],
      kind: 'pass',
      change: 'judged-change',
    });
    expect(written!.verdict.change).toBe('judged-change');
  });

  it('AC-62, AC-76: lists the choices of the spec and the decisions of an old plan', () => {
    const dir = 'a-change-01MB8AM73JP9BFXGCTS4BVXRKC';
    const folder = join(root, '.paqad/ledger/feature-evidence', dir);
    const plan = JSON.stringify({
      decisions: ['Use the small list. Source: request, "keep it small"', DECISION_ID],
    });
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'plan.json'), plan);
    writeFileSync(
      join(folder, 'specification.json'),
      JSON.stringify({ choices: { none: 'nothing is open', listed: [] } }),
    );
    const { receiptPath } = writeHudReceipt(root, 'ses-choices', {
      summary: 's',
      gates: [],
      kind: 'pass',
      change: dir,
    })!;
    const receipt = readFileSync(receiptPath, 'utf8');
    expect(receipt).toContain('- No choices. The reason is in the local record.');
    expect(receipt).not.toContain('nothing is open');
    expect(receipt).toContain('- Not recorded as a decision: Use the small list');
    expect(receipt).not.toContain('keep it small');
    expect(receipt).toContain(`- ${DECISION_ID}\n`);
    expect(readFileSync(join(folder, 'plan.json'), 'utf8')).toBe(plan);
  });

  describe('a skipped check', () => {
    const graded = {
      summary: '**▸ paqad** · Needs your attention',
      receipt: '**▸ paqad** · Needs your attention\n> 🔴 stage-evidence: missing [review]',
      gates: [
        { gate: 'stage-evidence', status: 'fail', detail: 'missing', remediation: null },
      ] as RepositoryVerificationVerdict['gates'],
      kind: 'fail' as const,
    };
    const skip = {
      summary: '**▸ paqad** · verification not applicable',
      gates: [],
      applicable: false as const,
    };

    it('AC-6: leaves the previous HUD files byte-identical', () => {
      const first = writeHudReceipt(root, 'ses-skip', graded)!;
      const receiptBefore = readFileSync(first.receiptPath);
      const verdictBefore = readFileSync(first.verdictPath);

      expect(writeHudReceipt(root, 'ses-skip', skip)).toBeNull();

      expect(readFileSync(first.receiptPath).equals(receiptBefore)).toBe(true);
      expect(readFileSync(first.verdictPath).equals(verdictBefore)).toBe(true);
      expect(JSON.parse(verdictBefore.toString('utf8'))).toMatchObject({
        word: 'Needs your attention',
        passed: false,
      });
    });

    it('AC-6: writes no HUD file in a session that has none yet', () => {
      expect(writeHudReceipt(root, 'ses-fresh', skip)).toBeNull();
      expect(existsSync(hudReceiptPath(root, 'ses-fresh'))).toBe(false);
      expect(existsSync(hudVerdictPath(root, 'ses-fresh'))).toBe(false);
    });

    it('AC-7: a verdict with zero gates and no kind writes nothing and returns null', () => {
      expect(writeHudReceipt(root, 'ses-empty', { summary: 's', gates: [] })).toBeNull();
      expect(existsSync(hudVerdictPath(root, 'ses-empty'))).toBe(false);
    });

    it('AC-7: a graded verdict still writes both files', () => {
      const written = writeHudReceipt(root, 'ses-graded', graded);
      expect(written).not.toBeNull();
      expect(existsSync(written!.receiptPath)).toBe(true);
      expect(written!.verdict).toMatchObject({ word: 'Needs your attention', passed: false });
    });
  });
});
