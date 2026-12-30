import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createPendingDecision, readPendingContractPacket } from '@/decisions/authoring.js';
import { autoEligibility, recordAutoAtStart } from '@/decisions/scoring/auto.js';
import { takeAutoPick } from '@/decisions/scoring/auto-pick.js';
import {
  cleanPointer,
  checkEvidence,
  evidenceProblem,
  sanitizeAgentText,
  searchText,
} from '@/decisions/scoring/evidence.js';
import { scoreOption } from '@/decisions/scoring/score.js';
import { evaluateSensitive, mergeFlags, sensitiveRowsFor } from '@/decisions/scoring/sensitive.js';

import { allLenses, option, rateFirst, scoreFile } from './fixtures.js';

describe('AC-2 AC-19 AC-20 the smaller checks that keep a rating honest', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'paqad-small-edges-'));
    mkdirSync(join(root, '.paqad/configs'), { recursive: true });
    mkdirSync(join(root, 'src/nested'), { recursive: true });
    writeFileSync(join(root, 'package.json'), '{\n  "name": "x"\n}\n');
    writeFileSync(join(root, 'src/a.ts'), 'alpha\nbeta\n');
    writeFileSync(join(root, 'src/nested/b.ts'), 'gamma\n');
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('strips hidden characters from agent text and from paths in a pointer', () => {
    const cleaned = Array.from(sanitizeAgentText('a\u202eb\u200bc\ud800\u0000d'));
    expect(cleaned.some((char) => ['\u202e', '\u200b', '\u0000'].includes(char))).toBe(false);
    expect(cleanPointer('e', { kind: 'file', path: 'src/\u200ba.ts', line: 2 })).toEqual({
      kind: 'file',
      path: 'src/a.ts',
      line: 2,
    });
    expect(() => cleanPointer('e', { kind: 'file', path: 'src/a.ts', line: 0 })).toThrow(
      /whole number/,
    );
    expect(() => cleanPointer('e', { kind: 'file', path: ' ' })).toThrow(/must be text/);
    expect(() => cleanPointer('e', { kind: 'file', path: 'x'.repeat(300) })).toThrow();
    expect(() => cleanPointer('e', { kind: 'nothing_found', search: 'x' })).not.toThrow();
  });

  it('stops a search at its file limit and skips folders it never reads', () => {
    mkdirSync(join(root, 'node_modules/pkg'), { recursive: true });
    writeFileSync(join(root, 'node_modules/pkg/c.ts'), 'gamma\n');
    expect(searchText(root, '.', 'gamma')?.path).toBe('src/nested/b.ts');
    expect(searchText(root, '.', 'alpha', 1)).toBeNull();
    expect(searchText(root, '.', 'absent')).toBeNull();
    expect(searchText(root, '../outside', 'x')).toBeNull();
    expect(searchText(root, 'src', 'beta')).toEqual({ path: 'src/a.ts', line: 2 });
  });

  it('checks documents, nothing-found claims and decisions', () => {
    writeFileSync(join(root, 'docs.md'), '# Title\n\n## Part one\n');
    expect(evidenceProblem(root, { kind: 'doc', path: 'docs.md', section: 'Part one' })).toBeNull();
    expect(evidenceProblem(root, { kind: 'doc', path: 'docs.md', section: 'Nope' })).toMatch(
      /no section/,
    );
    expect(evidenceProblem(root, { kind: 'doc', path: 'missing.md', section: 'x' })).toMatch(
      /does not exist/,
    );
    expect(evidenceProblem(root, { kind: 'doc', path: '../x.md', section: 'x' })).toMatch(
      /does not exist/,
    );
    expect(evidenceProblem(root, { kind: 'nothing_found', search: 'alpha', scope: 'src' })).toMatch(
      /finds it at src\/a.ts:1/,
    );
    expect(evidenceProblem(root, { kind: 'nothing_found', search: 'zzz' })).toBeNull();
    expect(evidenceProblem(root, { kind: 'decision', decision_id: 'not an id' })).toMatch(
      /does not exist/,
    );
    expect(evidenceProblem(root, { kind: 'rule', rule_id: 'R-404' })).toMatch(/does not exist/);
    expect(() => checkEvidence(root, 'e', { kind: 'bogus' })).toThrow();
  });

  it('reads the sensitive rows from the pick, the plan and the flags', () => {
    const noSecurity = scoreOption(
      allLenses({ 8: { answers: ['no', 'no', 'no', 'no', 'no'] } }),
      'yes',
    );
    const fine = scoreOption(allLenses(), 'yes');
    expect(
      sensitiveRowsFor({
        category: 'architecture-path',
        scores: { a: noSecurity, b: noSecurity },
        pickedKey: 'zzz',
      }),
    ).toEqual(expect.arrayContaining(['weakens-security']));
    expect(
      sensitiveRowsFor({ category: 'architecture-path', scores: { a: fine }, pickedKey: 'a' }),
    ).toEqual([]);
    expect(
      sensitiveRowsFor({
        category: 'architecture-path',
        undoClass: 'cannot',
        flags: ['payment'],
        paths: ['src/auth/login.ts'],
        planFlags: ['migration'],
      }),
    ).toEqual(expect.arrayContaining(['cannot-undo', 'flagged']));
    expect(mergeFlags(['a'], [' a ', '', 'b'])).toEqual(['a', 'b']);
    expect(
      evaluateSensitive({ category: 'architecture-path' }, { sensitive: true, rows: [], flags: [] })
        .sensitive,
    ).toBe(true);
  });

  describe('auto', () => {
    function open(title: string, extra: Record<string, unknown> = {}): string {
      return createPendingDecision(root, {
        category: 'architecture-path',
        title,
        context: 'Pick where review results are kept.',
        options: [
          { option_key: 'inline', label: 'In the review file' },
          { option_key: 'ledger', label: 'In the ledger' },
        ],
        change: 'change-small',
        scored: true,
        ...extra,
      }).id;
    }

    beforeEach(() => {
      writeFileSync(join(root, '.paqad/configs/decisions.yaml'), 'schema_version: 1\nauto: true\n');
      recordAutoAtStart(root, 'change-small');
    });

    it('asks a person while earlier answers are unchecked or there is no rating', () => {
      const id = open('Where do results live small a?');
      const packet = readPendingContractPacket(root, id)!;
      expect(
        autoEligibility(root, { ...packet, earlier_check: { status: 'required' } }),
      ).toMatchObject({
        eligible: false,
        reason: expect.stringMatching(/Earlier answers/),
      });
      expect(
        autoEligibility(root, {
          ...packet,
          score_check: { status: 'done', lens_version: '1', rated_by: 'r' },
        }),
      ).toMatchObject({
        eligible: false,
        reason: expect.stringMatching(/no rated first option/),
      });
      expect(takeAutoPick(root, id)).toMatchObject({ taken: false });
    });

    it('takes a fixed pick with the default reason and refuses a sensitive fixed question', () => {
      const fixed = open('Where do results live small b?', {
        fixed: true,
        recommendation: 'inline',
        scored: false,
      });
      expect(takeAutoPick(root, fixed)).toMatchObject({ taken: true, chosen: 'inline' });
      const noPick = open('Which badge colour should the footer use today?', {
        fixed: true,
        scored: false,
      });
      expect(takeAutoPick(root, noPick)).toMatchObject({
        taken: false,
        reason: expect.stringMatching(/no recommendation/),
      });
    });

    it('waits for the Adjudicator before taking a rated pick', () => {
      const id = open('Where do results live small c?');
      rateFirst(root, id, scoreFile(option('inline'), option('ledger')));
      expect(autoEligibility(root, readPendingContractPacket(root, id)!).reason).toMatch(
        /Adjudicator/,
      );
    });
  });
});
