import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { pluginIdentity } from '@/bundle/config.js';
import { checkPluginIdentity } from '@/health/plugin-identity-check.js';
import { isPluginInstalled, projectPluginId } from '@/health/plugin-install.js';
import { pluginIdentityChanges, pluginSettingsKeys } from '@/install/plugin-settings-keys.js';

import { writeBundleYaml } from '../_helpers/bundle-fixture.js';
import { useTempRoots } from '../_helpers/temp-roots.js';

const tempRoot = useTempRoots('paqad-plugin-id-');

describe('the bundling plugin id in host settings (AC-10, AC-11, AC-12)', () => {
  it('AC-10 bundled settings enable acme@acme-market with its marketplace and no paqad@eliyce key', () => {
    const root = tempRoot();
    writeBundleYaml(root);
    const keys = pluginSettingsKeys(true, pluginIdentity(root));
    expect(keys).toEqual({
      extraKnownMarketplaces: {
        'acme-market': {
          source: { source: 'github', repo: 'acme-org/acme-plugin' },
          autoUpdate: true,
        },
      },
      enabledPlugins: { 'acme@acme-market': true },
    });
    expect(JSON.stringify(keys)).not.toContain('paqad@eliyce');
  });

  it('AC-10 without bundle.yaml the keys are paqad own, as today', () => {
    expect(pluginSettingsKeys(false, pluginIdentity(tempRoot()))).toEqual(
      pluginSettingsKeys(false),
    );
    expect(pluginSettingsKeys(false).enabledPlugins).toEqual({ 'paqad@eliyce': true });
  });

  it('AC-11 doctor looks for acme@acme-market in bundled mode', () => {
    const root = tempRoot();
    writeBundleYaml(root);
    expect(projectPluginId(root)).toBe('acme@acme-market');
    const installed = join(tempRoot(), 'installed_plugins.json');
    writeFileSync(installed, JSON.stringify({ plugins: { 'paqad@eliyce': [{}] } }));
    expect(isPluginInstalled(installed, 'acme@acme-market')).toBe(false);
    expect(
      checkPluginIdentity(root, installed).some((row) =>
        row.detail.includes('acme@acme-market is not installed'),
      ),
    ).toBe(true);
    writeFileSync(installed, JSON.stringify({ plugins: { 'acme@acme-market': [{}] } }));
    expect(
      checkPluginIdentity(root, installed).some(
        (row) => row.detail === 'acme@acme-market is installed',
      ),
    ).toBe(true);
  });

  it('AC-12 a different plugin id or marketplace repo in settings is shown old and new', () => {
    const root = tempRoot();
    writeBundleYaml(root);
    mkdirSync(join(root, '.claude'), { recursive: true });
    const settings = {
      enabledPlugins: { 'paqad@eliyce': true },
      extraKnownMarketplaces: {
        'acme-market': { source: { source: 'github', repo: 'acme-org/old-plugin' } },
      },
    };
    writeFileSync(join(root, '.claude', 'settings.json'), JSON.stringify(settings));
    const changes = pluginIdentityChanges(settings, pluginIdentity(root));
    expect(changes).toEqual([
      { field: 'plugin id', from: 'paqad@eliyce', to: 'acme@acme-market' },
      { field: 'marketplace repo', from: 'acme-org/old-plugin', to: 'acme-org/acme-plugin' },
    ]);
    const row = checkPluginIdentity(root, join(root, 'none.json')).find((r) =>
      r.detail.startsWith('.claude/settings.json'),
    );
    expect(row?.detail).toContain('plugin id changes from paqad@eliyce to acme@acme-market');
  });
});
