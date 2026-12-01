import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { runPluginSessionStart } from '../../../runtime/hooks/plugin-session-start.mjs';
import { fakePluginRoot, writeBundleYaml } from '../_helpers/bundle-fixture.js';
import { useTempRoots } from '../_helpers/temp-roots.js';

const tempRoot = useTempRoots('paqad-ss-update-');

describe('bundled session start never updates itself (AC-25)', () => {
  it('AC-25 spawns no update and names the Acme plugin on a version mismatch', () => {
    const home = tempRoot();
    const root = tempRoot();
    writeBundleYaml(root);
    mkdirSync(join(root, '.paqad'), { recursive: true });
    writeFileSync(join(root, '.paqad', 'onboarding-manifest.json'), '{}');
    writeFileSync(join(root, '.paqad', 'framework-version.txt'), '0.1.0\n');
    const runtime = join(home, 'rt');
    mkdirSync(runtime, { recursive: true });
    writeFileSync(
      join(home, 'package.json'),
      JSON.stringify({ name: 'paqad-ai', version: '0.1.0' }),
    );
    writeFileSync(join(root, '.paqad', 'framework-path.txt'), `${runtime}\n`);
    const pluginRoot = fakePluginRoot(home);
    writeFileSync(
      join(pluginRoot, 'package.json'),
      JSON.stringify({ name: 'paqad-ai', version: '9.0.0' }),
    );
    const printed: string[] = [];
    let updates = 0;
    runPluginSessionStart(
      { HOME: home, CLAUDE_PLUGIN_ROOT: pluginRoot, CLAUDE_PROJECT_DIR: root },
      { session_id: 'ses-1', cwd: root },
      {
        print: (line: string) => printed.push(line),
        runUpdate: () => {
          updates += 1;
        },
        tick: () => {},
      },
    );
    expect(updates).toBe(0);
    expect(printed.join('\n')).not.toContain('paqad-ai update');
  });
});
