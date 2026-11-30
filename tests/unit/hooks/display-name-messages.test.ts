import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { describe, expect, it } from 'vitest';

import { fakePluginRoot, writeBundleYaml } from '../_helpers/bundle-fixture.js';
import { useTempRoots } from '../_helpers/temp-roots.js';

const GATE = resolve(__dirname, '../../../runtime/hooks/agent-entry-gate.mjs');
const HEARTBEAT = resolve(__dirname, '../../../runtime/hooks/lib/hud-heartbeat.mjs');
// A bare product word: not part of .paqad, paqad-ai, paqad@..., PAQAD_ or a path.
const BARE_PAQAD = /(?<![./\w$-])paqad(?![\w@-])/;

const tempRoot = useTempRoots('paqad-display-name-');

function project(withBundle: boolean): { root: string; env: NodeJS.ProcessEnv } {
  const root = tempRoot();
  const home = tempRoot();
  mkdirSync(join(root, '.paqad'), { recursive: true });
  writeFileSync(join(root, 'CLAUDE.md'), '');
  writeFileSync(join(root, '.paqad', 'framework-path.txt'), '~/.paqad-ai/current\n');
  spawnSync('git', ['init', '-q'], { cwd: root });
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, CLAUDE_PROJECT_DIR: root };
  for (const key of [
    'CLAUDE_PLUGIN_ROOT',
    'PLUGIN_ROOT',
    'CLAUDE_PLUGIN_DATA',
    'PLUGIN_DATA',
    'PAQAD_DISABLED',
  ]) {
    delete env[key];
  }
  if (withBundle) {
    writeBundleYaml(root);
    env.CLAUDE_PLUGIN_ROOT = fakePluginRoot(home);
  }
  return { root, env };
}

function blockedEdit(root: string, env: NodeJS.ProcessEnv): string {
  const payload = JSON.stringify({
    tool_name: 'Write',
    tool_input: { file_path: join(root, 'src', 'a.ts') },
    session_id: 'ses-1',
    cwd: root,
  });
  const run = spawnSync('node', [GATE], { cwd: root, env, input: payload, encoding: 'utf8' });
  return run.stderr;
}

describe('hook stop messages use the display name (AC-6, AC-7, AC-8)', () => {
  it('AC-6 a blocked edit names Acme and never the bare word paqad', () => {
    const { root, env } = project(true);
    const stop = blockedEdit(root, env);
    expect(stop).toContain('[Acme] Blocked: load the Acme framework before editing.');
    for (const line of stop.split('\n')) expect(line).not.toMatch(BARE_PAQAD);
  });

  it('AC-7 without bundle.yaml the same stop message reads paqad as today', () => {
    const { root, env } = project(false);
    const stop = blockedEdit(root, env);
    expect(stop).toContain('[paqad] Blocked: load the paqad framework before editing.');
  });

  it('AC-8 the hook log keeps the word paqad and never the display name', () => {
    const { root, env } = project(true);
    blockedEdit(root, env);
    const log = join(root, '.paqad', 'logs', 'hooks.log');
    if (existsSync(log)) expect(readFileSync(log, 'utf8')).not.toContain('Acme');
    const probe = spawnSync(
      'node',
      [
        '--input-type=module',
        '-e',
        `const m = await import(${JSON.stringify(pathToFileURL(HEARTBEAT).href)}); process.stdout.write(m.HUD_NOT_ATTACHED_NOTE);`,
      ],
      { cwd: root, env, encoding: 'utf8' },
    );
    expect(probe.stdout).toContain('fresh Acme snapshot');
    expect(readFileSync(HEARTBEAT, 'utf8')).toMatch(
      /HUD_NOT_ATTACHED_LOG =\s+'HUD not attached: [^']*paqad snapshot/,
    );
  });
});
