import { describe, expect, it } from 'vitest';

import {
  agentPrefix,
  bundleMode,
  displayName,
  frameworkLinkReference,
  parseBundleConfigText,
  pluginIdentity,
  pluginNamespace,
  readYamlNested,
} from '../../../runtime/hooks/lib/bundle-config.mjs';
import {
  acmeYamlWith,
  ACME_BUNDLE_YAML,
  fakePluginRoot,
  writeBundleYaml,
} from '../_helpers/bundle-fixture.js';
import { useTempRoots } from '../_helpers/temp-roots.js';

const tempRoot = useTempRoots('paqad-bundle-lib-');

describe('hook bundle config reader', () => {
  it('AC-1 returns the defaults with no bundle.yaml', () => {
    const root = tempRoot();
    expect(displayName(root)).toBe('paqad');
    expect(agentPrefix(root)).toBe('paqad-');
    expect(pluginNamespace(root)).toBe('paqad');
    expect(pluginIdentity(root).pluginId).toBe('paqad@eliyce');
    expect(frameworkLinkReference(root)).toBe('~/.paqad-ai/current');
  });

  it('reads the three-level marketplace keys', () => {
    expect(readYamlNested(ACME_BUNDLE_YAML, ['marketplace', 'source', 'repo'])).toBe(
      'acme-org/acme-plugin',
    );
    expect(readYamlNested(ACME_BUNDLE_YAML, ['marketplace', 'source', 'source'])).toBe('github');
    expect(readYamlNested(ACME_BUNDLE_YAML, ['marketplace', 'key'])).toBe('acme-market');
    expect(readYamlNested(ACME_BUNDLE_YAML, ['marketplace', 'source', 'missing'])).toBeUndefined();
  });

  it('AC-3 refuses a bad file without throwing', () => {
    const read = parseBundleConfigText(acmeYamlWith({ plugin_id: 'acme' }));
    expect(read).toMatchObject({ status: 'invalid', field: 'plugin_id' });
    expect(() => parseBundleConfigText('\u0000:::\n  - [')).not.toThrow();
  });

  it('decides bundled and hint mode like the TS reader', () => {
    const root = tempRoot();
    const home = tempRoot();
    writeBundleYaml(root);
    expect(bundleMode(root, { roots: [fakePluginRoot(home)] })).toBe('bundled');
    expect(bundleMode(root, { roots: [fakePluginRoot(home, 'paqad@eliyce')] })).toBe('hint');
  });
});
