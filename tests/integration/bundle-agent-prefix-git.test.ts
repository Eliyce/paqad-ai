import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { useDisplayNameRoot } from '@/bundle/current.js';
import { stageForAgentName } from '@/stage-isolation/stage-agents.js';
import { renderStageAgentFiles, withManagedMarker } from '@/stage-isolation/agent-writer.js';
import { refreshProjectAgents } from '@/stage-isolation/project-refresh.js';

import { writeBundleYaml } from '../unit/_helpers/bundle-fixture.js';

const roots: string[] = [];
afterEach(() => {
  useDisplayNameRoot(undefined);
  while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true });
});

function gitRepo(): string {
  const root = mkdtempSync(join(tmpdir(), 'paqad-prefix-git-'));
  roots.push(root);
  execFileSync('git', ['init', '-q'], { cwd: root });
  return root;
}

function untracked(root: string): string {
  return execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], {
    cwd: root,
    encoding: 'utf8',
  });
}

describe('agents named from the bundle prefix in a git repository (AC-13, AC-16)', () => {
  it('AC-13 writes acme-* agents that git status does not show, and recognises them as stage agents', () => {
    const root = gitRepo();
    writeBundleYaml(root);
    useDisplayNameRoot(root);
    refreshProjectAgents(root);
    const names = readdirSync(join(root, '.claude', 'agents')).filter((name) =>
      name.endsWith('.md'),
    );
    expect(names.length).toBeGreaterThan(0);
    expect(names.every((name) => name.startsWith('acme-'))).toBe(true);
    expect(untracked(root)).not.toMatch(/\.claude\/agents\/acme-/);
    expect(stageForAgentName('acme-planning')).toBe('planning');
  });

  it('AC-16 removes old paqad-* agents in the same run and drops the old ignore line once they are gone', () => {
    const root = gitRepo();
    const dir = join(root, '.claude', 'agents');
    mkdirSync(dir, { recursive: true });
    for (const { name, content } of renderStageAgentFiles('claude-code')) {
      writeFileSync(join(dir, name), withManagedMarker(content));
    }
    writeBundleYaml(root);
    useDisplayNameRoot(root);
    refreshProjectAgents(root);
    expect(existsSync(join(dir, 'paqad-planning.md'))).toBe(false);
    expect(existsSync(join(dir, 'acme-planning.md'))).toBe(true);
    expect(untracked(root)).not.toMatch(/\.claude\/agents\/(acme|paqad)-/);
  });
});
