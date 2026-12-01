import { describe, expect, it } from 'vitest';

import { setUpdateSetting } from '@/cli/commands/config.js';
import { cloudSetupCommand, resolveUpdatePolicy, teamVersion } from '@/update/update-policy.js';

import { writeBundleYaml } from '../_helpers/bundle-fixture.js';
import { useTempRoots } from '../_helpers/temp-roots.js';

const tempRoot = useTempRoots('paqad-config-managed-');

describe('a version managed by the bundling plugin (AC-27, AC-29)', () => {
  it('AC-27 config set updates.minimum_version warns that Acme manages the value', () => {
    const root = tempRoot();
    writeBundleYaml(root);
    const result = setUpdateSetting(root, 'updates.minimum_version', '2.1.0', {});
    expect(result.lines[0]).toContain('Acme manages this version (2.0.0)');
  });

  it('AC-29 the cloud command installs exactly managed_version', () => {
    const root = tempRoot();
    writeBundleYaml(root);
    const policy = resolveUpdatePolicy(root, {});
    expect(cloudSetupCommand(teamVersion(policy))).toContain('npm i -g paqad-ai@2.0.0 ');
  });
});
