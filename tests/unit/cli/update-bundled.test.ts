import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { bundledUpdateMessage } from '@/cli/commands/update.js';

import { fakePluginRoot, writeBundleYaml } from '../_helpers/bundle-fixture.js';
import { useTempRoots } from '../_helpers/temp-roots.js';

const SILENT_UPDATE = resolve(__dirname, '../../../runtime/hooks/silent-update.mjs');
const tempRoot = useTempRoots('paqad-update-bundled-');

describe('no self-update inside a bundle (AC-25, AC-26)', () => {
  it('AC-26 paqad-ai update says updates come with the Acme plugin and changes nothing', () => {
    const root = tempRoot();
    writeBundleYaml(root);
    const before = readdirSync(root, { recursive: true });
    const message = bundledUpdateMessage(root, { roots: [fakePluginRoot(tempRoot())] });
    expect(message).toContain('Updates come with the Acme plugin');
    expect(message).toContain('nothing was downloaded or changed');
    expect(readdirSync(root, { recursive: true })).toEqual(before);
    expect(bundledUpdateMessage(tempRoot(), { roots: [] })).toBeNull();
  });

  it('AC-25 the silent-update hook spawns nothing when bundle.yaml is there', () => {
    const root = tempRoot();
    writeBundleYaml(root);
    const run = spawnSync(process.execPath, [SILENT_UPDATE], {
      cwd: root,
      env: {
        ...process.env,
        CLAUDE_PROJECT_DIR: root,
        HOME: tempRoot(),
        PATH: '',
        PAQAD_DISABLED: '',
      },
      input: '{}',
      encoding: 'utf8',
    });
    expect(run.status).toBe(0);
    expect(readdirSync(join(root, '.paqad'))).not.toContain('locks');
  });
});
