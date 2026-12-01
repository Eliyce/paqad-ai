import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  agentPrefix,
  bundleLinkReference,
  bundleMode,
  bundleSlug,
  displayName,
  frameworkLinkReference,
  managedVersion,
  parseBundleConfigText,
  pluginIdFromRoot,
  pluginIdentity,
  pluginNamespace,
  readBundleConfig,
} from '@/bundle/index.js';

import { acmeYamlWith, fakePluginRoot, writeBundleYaml } from '../_helpers/bundle-fixture.js';
import { useTempRoots } from '../_helpers/temp-roots.js';

const tempRoot = useTempRoots('paqad-bundle-');

describe('bundle config reader (AC-1: defaults with no bundle.yaml)', () => {
  it('AC-1 returns paqad defaults when the file is absent', () => {
    const root = tempRoot();
    expect(readBundleConfig(root)).toEqual({ status: 'absent' });
    expect(displayName(root)).toBe('paqad');
    expect(pluginIdentity(root)).toEqual({
      pluginId: 'paqad@eliyce',
      marketplaceKey: 'eliyce',
      marketplaceRepo: 'Eliyce/paqad-claude-plugin',
    });
    expect(agentPrefix(root)).toBe('paqad-');
    expect(pluginNamespace(root)).toBe('paqad');
    expect(frameworkLinkReference(root)).toBe('~/.paqad-ai/current');
    expect(managedVersion(root)).toBeUndefined();
    expect(bundleMode(root, { roots: [] })).toBe('none');
  });
});

describe('bundle config reader with the Acme fixture', () => {
  it('reads every field', () => {
    const root = tempRoot();
    writeBundleYaml(root);
    expect(displayName(root)).toBe('Acme');
    expect(pluginIdentity(root)).toEqual({
      pluginId: 'acme@acme-market',
      marketplaceKey: 'acme-market',
      marketplaceRepo: 'acme-org/acme-plugin',
    });
    expect(agentPrefix(root)).toBe('acme-');
    expect(pluginNamespace(root)).toBe('acme');
    expect(managedVersion(root)).toBe('2.0.0');
    expect(frameworkLinkReference(root)).toBe('~/.paqad-ai/bundles/acme-acme-market/current');
  });

  it('AC-4 defaults the agent prefix to paqad- when agent_prefix is absent', () => {
    const read = parseBundleConfigText(acmeYamlWith({ agent_prefix: null }));
    expect(read.status).toBe('valid');
    if (read.status === 'valid') expect(read.config.agentPrefix).toBe('paqad-');
  });
});

describe('bundle config refusals (AC-3, AC-5)', () => {
  const cases: [string, Record<string, string | null>, string][] = [
    ['unknown schema_version', { schema_version: '2' }, 'schema_version'],
    ['empty display_name', { display_name: '""' }, 'display_name'],
    ['plugin_id without @', { plugin_id: 'acme' }, 'plugin_id'],
    ['source that is not github', { source: 'gitlab' }, 'marketplace.source.source'],
    [
      'repo with a URL',
      { repo: 'https://example.com/acme-org/acme-plugin' },
      'marketplace.source.repo',
    ],
    ['repo with a path', { repo: '../acme-org/acme' }, 'marketplace.source.repo'],
    ['bad managed_version', { managed_version: '^2.0' }, 'managed_version'],
    ['hostile agent_prefix', { agent_prefix: '"*"' }, 'agent_prefix'],
    ['display_name with a backtick', { display_name: 'Ac`me' }, 'display_name'],
    ['display_name over 40 characters', { display_name: 'A'.repeat(41) }, 'display_name'],
    ['display_name with a newline', { display_name: '"Ac\\nme"' }, 'display_name'],
  ];
  for (const [label, change, field] of cases) {
    it(`AC-3 AC-5 refuses ${label} with one warning naming ${field}`, () => {
      const read = parseBundleConfigText(acmeYamlWith(change));
      expect(read.status).toBe('invalid');
      if (read.status === 'invalid') {
        expect(read.field).toBe(field);
        expect(read.warning).toContain(field);
      }
    });
  }

  it('AC-3 a refused file falls back to the defaults and never to its values', () => {
    const root = tempRoot();
    writeBundleYaml(root, acmeYamlWith({ plugin_id: 'acme' }));
    expect(displayName(root)).toBe('paqad');
    expect(pluginIdentity(root).pluginId).toBe('paqad@eliyce');
    expect(bundleMode(root, { roots: [] })).toBe('none');
  });

  it('refuses an empty or comment-only file naming schema_version', () => {
    for (const text of ['', '# just a comment\n']) {
      const read = parseBundleConfigText(text);
      expect(read.status === 'invalid' && read.field).toBe('schema_version');
    }
  });
});

describe('bundle slug (AC-19)', () => {
  it('AC-19 keeps only [a-z0-9-] so the link stays under ~/.paqad-ai/bundles/', () => {
    expect(bundleSlug('acme@acme-market')).toBe('acme-acme-market');
    expect(bundleSlug('../../etc@x/y')).toBe('etc-x-y');
    expect(bundleLinkReference('a/../b@c')).toBe('~/.paqad-ai/bundles/a-b-c/current');
    expect(bundleLinkReference('../')).toMatch(/^~\/\.paqad-ai\/bundles\/[a-z0-9-]+\/current$/);
  });
});

describe('bundle mode (FR-4)', () => {
  it('is bundled when the running plugin root is the plugin bundle.yaml names', () => {
    const root = tempRoot();
    const home = tempRoot();
    writeBundleYaml(root);
    const pluginRoot = fakePluginRoot(home);
    expect(pluginIdFromRoot(pluginRoot)).toBe('acme@acme-market');
    expect(bundleMode(root, { roots: [pluginRoot] })).toBe('bundled');
  });

  it('is bundled when the CLI runs from the plugin data copy', () => {
    const root = tempRoot();
    const home = tempRoot();
    writeBundleYaml(root);
    const data = join(home, '.claude', 'plugins', 'data', 'acme-acme-market', 'runtime');
    mkdirSync(data, { recursive: true });
    expect(bundleMode(root, { roots: [data] })).toBe('bundled');
  });

  it('is hint when paqad own plugin or the npm install runs', () => {
    const root = tempRoot();
    const home = tempRoot();
    writeBundleYaml(root);
    expect(bundleMode(root, { roots: [fakePluginRoot(home, 'paqad@eliyce')] })).toBe('hint');
    expect(bundleMode(root, { roots: ['/usr/local/lib/node_modules/paqad-ai'] })).toBe('hint');
  });

  it('never reads an unknown layout as bundled', () => {
    expect(pluginIdFromRoot('/opt/acme/acme-market/1.0.0')).toBeUndefined();
  });
});
