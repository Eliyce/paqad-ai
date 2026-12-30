import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  checkEvidence,
  cleanPointer,
  evidenceProblem,
  searchText,
  sanitizeAgentText,
} from '@/decisions/scoring/evidence.js';
import { ScoringRefusal } from '@/decisions/scoring/score.js';

describe('AC-2 evidence is a pointer the script can check', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'paqad-evidence-'));
    mkdirSync(join(root, 'src'), { recursive: true });
    mkdirSync(join(root, 'docs'), { recursive: true });
    mkdirSync(join(root, '.paqad/decisions/resolved'), { recursive: true });
    mkdirSync(join(root, 'docs/instructions/rules'), { recursive: true });
    writeFileSync(join(root, 'src/a.ts'), 'one\ntwo\nthree\n');
    writeFileSync(join(root, 'docs/guide.md'), '# Guide\n\n## Retry limits\n\ntext\n');
    writeFileSync(join(root, '.paqad/decisions/resolved/D-01J000000000000000000000A1.json'), '{}');
    writeFileSync(
      join(root, '.paqad/compiled-rules.json'),
      JSON.stringify({ rules: [{ rule_id: 'RULE-7' }] }),
    );
    writeFileSync(join(root, 'docs/instructions/rules/other.md'), 'RULE-9 says things\n');
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('accepts a file and line that exist and refuses ones that do not', () => {
    expect(evidenceProblem(root, { kind: 'file', path: 'src/a.ts', line: 3 })).toBeNull();
    expect(evidenceProblem(root, { kind: 'file', path: 'src/a.ts' })).toBeNull();
    expect(evidenceProblem(root, { kind: 'file', path: 'src/missing.ts' })).toMatch(
      /does not exist/,
    );
    expect(evidenceProblem(root, { kind: 'file', path: 'src/a.ts', line: 99 })).toMatch(
      /line 99 does not exist/,
    );
  });

  it('reads a directory as no lines, so a line in it never exists and a search skips it', () => {
    expect(evidenceProblem(root, { kind: 'file', path: 'src', line: 1 })).toMatch(/does not exist/);
    expect(searchText(root, 'src', 'one')).toEqual({ path: 'src/a.ts', line: 1 });
    expect(searchText(root, 'src/a.ts', 'two')).toEqual({ path: 'src/a.ts', line: 2 });
    expect(searchText(root, 'missing-dir', 'one')).toBeNull();
  });

  it('refuses a path that leaves the project or is absolute', () => {
    expect(evidenceProblem(root, { kind: 'file', path: '../outside.ts' })).toMatch(
      /inside the project/,
    );
    expect(evidenceProblem(root, { kind: 'file', path: '/etc/hosts' })).toMatch(
      /inside the project/,
    );
  });

  it('refuses a link that points out of the project', () => {
    symlinkSync(tmpdir(), join(root, 'escape'));
    expect(evidenceProblem(root, { kind: 'file', path: 'escape' })).toMatch(/inside the project/);
  });

  it('checks that a rule exists in the compiled rules or the rules docs', () => {
    expect(evidenceProblem(root, { kind: 'rule', rule_id: 'RULE-7' })).toBeNull();
    expect(evidenceProblem(root, { kind: 'rule', rule_id: 'RULE-9' })).toBeNull();
    expect(evidenceProblem(root, { kind: 'rule', rule_id: 'RULE-404' })).toMatch(/does not exist/);
  });

  it('checks that a doc section exists by heading or by slug', () => {
    expect(
      evidenceProblem(root, { kind: 'doc', path: 'docs/guide.md', section: 'Retry limits' }),
    ).toBeNull();
    expect(
      evidenceProblem(root, { kind: 'doc', path: 'docs/guide.md', section: '#retry-limits' }),
    ).toBeNull();
    expect(evidenceProblem(root, { kind: 'doc', path: 'docs/guide.md', section: 'Nope' })).toMatch(
      /no section/,
    );
    expect(evidenceProblem(root, { kind: 'doc', path: 'docs/none.md', section: 'x' })).toMatch(
      /does not exist/,
    );
  });

  it('checks that an earlier decision exists', () => {
    expect(
      evidenceProblem(root, { kind: 'decision', decision_id: 'D-01J000000000000000000000A1' }),
    ).toBeNull();
    expect(
      evidenceProblem(root, { kind: 'decision', decision_id: 'D-01J000000000000000000000ZZ' }),
    ).toMatch(/does not exist/);
    expect(evidenceProblem(root, { kind: 'decision', decision_id: '../x' })).toMatch(
      /does not exist/,
    );
  });

  it('refuses a nothing found claim when the search finds something', () => {
    expect(evidenceProblem(root, { kind: 'nothing_found', search: 'unicorn' })).toBeNull();
    expect(evidenceProblem(root, { kind: 'nothing_found', search: 'two' })).toMatch(
      /finds it at src\/a\.ts:2/,
    );
    expect(
      evidenceProblem(root, { kind: 'nothing_found', search: 'two', scope: 'docs' }),
    ).toBeNull();
    expect(
      evidenceProblem(root, { kind: 'nothing_found', search: 'text', scope: 'docs/guide.md' }),
    ).toMatch(/docs\/guide\.md:5/);
  });

  it('never reads the ledger or node_modules when searching', () => {
    mkdirSync(join(root, 'node_modules/x'), { recursive: true });
    writeFileSync(join(root, 'node_modules/x/i.js'), 'zebra');
    writeFileSync(join(root, '.paqad/zebra.txt'), 'zebra');
    expect(evidenceProblem(root, { kind: 'nothing_found', search: 'zebra' })).toBeNull();
  });

  it('keeps evidence a pointer, never a body', () => {
    expect(() =>
      cleanPointer('evidence[0]', { kind: 'file', path: 'src/a.ts', snippet: 'one\ntwo' }),
    ).toThrow(/never a body/);
    expect(() =>
      cleanPointer('evidence[0]', { kind: 'doc', path: 'docs/guide.md', section: 'x'.repeat(201) }),
    ).toThrow(/at most 200/);
    expect(() => cleanPointer('evidence[0]', { kind: 'file' })).toThrow(/path is missing/);
    expect(() => cleanPointer('evidence[0]', { kind: 'file', path: 'a', line: 0 })).toThrow(
      /whole number/,
    );
    expect(() => cleanPointer('evidence[0]', 'text')).toThrow(ScoringRefusal);
    expect(() => cleanPointer('evidence[0]', { kind: 'web' })).toThrow(/must be file/);
  });

  it('names the field in a refusal', () => {
    expect(() =>
      checkEvidence(root, 'options[1].lenses[3].evidence[0]', {
        kind: 'rule',
        rule_id: 'RULE-404',
      }),
    ).toThrow('options[1].lenses[3].evidence[0]: Rule RULE-404 does not exist.');
  });

  it('strips markup and control characters from agent text', () => {
    expect(sanitizeAgentText('**Bold** <script>alert(1)</script> [link](http://x) `code`')).toBe(
      'Bold alert(1) link code',
    );
    expect(sanitizeAgentText('a\u0000b\u001b[31mred\u202etxt\nnext')).toBe('a b [31mred txt next');
    expect(sanitizeAgentText('# Heading\n> quote')).toBe('Heading quote');
    expect(sanitizeAgentText('```js\nx()\n``` after')).toBe('after');
  });

  it('cleans control characters out of pointer text fields', () => {
    const clean = cleanPointer('e', {
      kind: 'doc',
      path: 'docs/guide.md',
      section: 'Retry\u0007 *limits*',
    });
    expect(clean).toEqual({ kind: 'doc', path: 'docs/guide.md', section: 'Retry limits' });
  });
});
