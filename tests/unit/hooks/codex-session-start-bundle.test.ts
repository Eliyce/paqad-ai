import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  readMinimumVersion,
  writeMinimumVersion,
} from '../../../runtime/hooks/lib/bundle-session.mjs';
import { runCodexPluginSessionStart } from '../../../runtime/hooks/plugin-session-start.mjs';
import { fakePluginRoot, writeBundleYaml } from '../_helpers/bundle-fixture.js';
import { useTempRoots } from '../_helpers/temp-roots.js';

const tempRoot = useTempRoots('paqad-codex-ss-');

describe('the Codex session start in bundled mode (AC-21, AC-25, AC-27)', () => {
  it('AC-21 AC-25 AC-27 warns checks off, resets the managed version, spawns no update and names Acme', async () => {
    const home = tempRoot();
    const root = tempRoot();
    writeBundleYaml(root);
    mkdirSync(join(root, '.paqad'), { recursive: true });
    writeFileSync(join(root, '.paqad', 'onboarding-manifest.json'), '{}');
    writeFileSync(join(root, '.paqad', 'framework-version.txt'), '0.1.0\n');
    writeFileSync(
      join(root, '.paqad', 'framework-path.txt'),
      '~/.paqad-ai/bundles/acme-acme-market/current\n',
    );
    writeMinimumVersion(root, '2.1.0');
    const pluginRoot = fakePluginRoot(home);
    writeFileSync(
      join(pluginRoot, 'package.json'),
      JSON.stringify({ name: 'paqad-ai', version: '9.0.0' }),
    );
    const printed: string[] = [];
    let updates = 0;
    await runCodexPluginSessionStart(
      { HOME: home, PLUGIN_ROOT: pluginRoot, CLAUDE_PROJECT_DIR: root },
      { session_id: 'ses-1', cwd: root },
      {
        print: (line: string) => printed.push(line),
        runUpdate: () => {
          updates += 1;
        },
        loadRefresh: async () => null,
        onPath: () => true,
      },
    );
    const text = printed.join('\n');
    expect(text).toContain('Checks are off: Acme missing');
    expect(text).toContain('reset to 2.0.0');
    expect(readMinimumVersion(root)).toBe('2.0.0');
    expect(updates).toBe(0);
    expect(text).not.toContain('paqad-ai update');
  });
});
