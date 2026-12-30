import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  decisionFilesOfChange,
  uncommittedDecisionFiles,
  uncommittedDecisionMessage,
} from '@/decisions/scoring/commit-check.js';

function git(root: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8' });
}

const shellFor = (root: string) => ({
  run: async (command: string, args: string[]) => {
    try {
      return {
        stdout: execFileSync(command, args, { cwd: root, encoding: 'utf8' }),
        stderr: '',
        exitCode: 0,
      };
    } catch {
      return { stdout: '', stderr: '', exitCode: 1 };
    }
  },
});

describe('AC-14 a decision file of the change must be committed before the PR opens', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'paqad-commit-check-'));
    git(root, 'init', '-q');
    git(root, 'config', 'user.email', 't@example.com');
    git(root, 'config', 'user.name', 'T');
    mkdirSync(join(root, '.paqad/decisions/resolved'), { recursive: true });
    mkdirSync(join(root, '.paqad/decisions/pending'), { recursive: true });
    writeFileSync(
      join(root, '.paqad/decisions/resolved/D-A.json'),
      JSON.stringify({ change: 'c1' }),
    );
    writeFileSync(
      join(root, '.paqad/decisions/resolved/D-B.json'),
      JSON.stringify({ change: 'other' }),
    );
    writeFileSync(
      join(root, '.paqad/decisions/pending/D-C.json'),
      JSON.stringify({ change: 'c1' }),
    );
    writeFileSync(join(root, '.paqad/decisions/pending/D-D.json'), '{ not json');
  });

  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('lists only the decision files of this change', () => {
    expect(decisionFilesOfChange(root, 'c1')).toEqual([
      '.paqad/decisions/pending/D-C.json',
      '.paqad/decisions/resolved/D-A.json',
    ]);
  });

  it('finds untracked files, then nothing once they are committed', async () => {
    const loose = await uncommittedDecisionFiles(root, 'c1', shellFor(root));
    expect(loose).toEqual([
      '.paqad/decisions/pending/D-C.json',
      '.paqad/decisions/resolved/D-A.json',
    ]);
    expect(uncommittedDecisionMessage(loose)).toContain('not committed yet');
    git(root, 'add', '.paqad');
    expect(await uncommittedDecisionFiles(root, 'c1', shellFor(root))).toHaveLength(2);
    git(root, 'commit', '-q', '-m', 'x');
    expect(await uncommittedDecisionFiles(root, 'c1', shellFor(root))).toEqual([]);
  });

  it('finds a committed file that was changed afterwards', async () => {
    git(root, 'add', '.paqad');
    git(root, 'commit', '-q', '-m', 'x');
    writeFileSync(
      join(root, '.paqad/decisions/resolved/D-A.json'),
      JSON.stringify({ change: 'c1', again: 1 }),
    );
    expect(await uncommittedDecisionFiles(root, 'c1', shellFor(root))).toEqual([
      '.paqad/decisions/resolved/D-A.json',
    ]);
  });

  it('has nothing to check for a change with no decision file', async () => {
    expect(await uncommittedDecisionFiles(root, 'none', shellFor(root))).toEqual([]);
  });
});
