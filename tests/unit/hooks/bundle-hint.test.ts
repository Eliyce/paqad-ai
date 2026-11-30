import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { checkPluginIdentity } from '@/health/plugin-identity-check.js';
import { writeGitignore } from '@/onboarding/gitignore-writer.js';

import { standDownReason } from '../../../runtime/hooks/lib/paqad-disabled.mjs';
import { bundleSessionStart } from '../../../runtime/hooks/plugin-session-start.mjs';
import { fakePluginRoot, writeBundleYaml } from '../_helpers/bundle-fixture.js';
import { useTempRoots } from '../_helpers/temp-roots.js';

const GATE = resolve(__dirname, '../../../runtime/hooks/agent-entry-gate.mjs');
const tempRoot = useTempRoots('paqad-hint-');
const HINT =
  'This project is managed by a product built on paqad; use its plugin. (acme@acme-market)';

describe('one hint line when another product manages the project (AC-31, AC-32, AC-33)', () => {
  it('AC-31 paqad own plugin prints exactly one hint per session start and its hooks stand down', () => {
    const home = tempRoot();
    const root = tempRoot();
    writeBundleYaml(root);
    const own = fakePluginRoot(home, 'paqad@eliyce');
    const env = { HOME: home, CLAUDE_PLUGIN_ROOT: own, CLAUDE_PROJECT_DIR: root };
    for (let start = 0; start < 2; start += 1) {
      const printed: string[] = [];
      expect(
        bundleSessionStart(own, env, undefined, { print: (l: string) => printed.push(l) }),
      ).toBe('stop');
      expect(printed).toEqual([HINT]);
    }
    expect(standDownReason({ cwd: root }, env)).toBe('bundle');
    const blocked = spawnSync(process.execPath, [GATE], {
      cwd: root,
      env: { ...process.env, ...env },
      input: JSON.stringify({
        tool_name: 'Write',
        tool_input: { file_path: join(root, 'a.ts') },
        cwd: root,
      }),
      encoding: 'utf8',
    });
    expect(blocked.status).toBe(0);
    const cli = spawnSync(
      process.execPath,
      [resolve(__dirname, '../../../dist/cli/index.js'), '--version'],
      {
        cwd: root,
        encoding: 'utf8',
      },
    );
    expect(cli.status).toBe(0);
  });

  it('AC-32 doctor reports checks off with the reason in hint mode', () => {
    const root = tempRoot();
    writeBundleYaml(root);
    const row = checkPluginIdentity(root).find((r) => r.detail.startsWith('checks off'));
    expect(row?.detail).toContain('managed by a product built on paqad (acme@acme-market)');
  });

  it('AC-33 the managed ignore block keeps .paqad/configs/bundle.yaml tracked', () => {
    const root = mkdtempSync(join(tmpdir(), 'paqad-hint-git-'));
    execFileSync('git', ['init', '-q'], { cwd: root });
    writeBundleYaml(root);
    mkdirSync(join(root, '.paqad', 'session'), { recursive: true });
    writeFileSync(join(root, '.paqad', 'session', 'x'), '');
    writeGitignore(root);
    const ignored = spawnSync('git', ['check-ignore', '.paqad/configs/bundle.yaml'], { cwd: root });
    expect(ignored.status).toBe(1);
  });
});
