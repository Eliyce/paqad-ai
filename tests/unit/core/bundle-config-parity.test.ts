import { describe, expect, it } from 'vitest';

import { parseBundleConfigText } from '@/bundle/index.js';

import { parseBundleConfigText as parseInHook } from '../../../runtime/hooks/lib/bundle-config.mjs';
import { acmeYamlWith, ACME_BUNDLE_YAML } from '../_helpers/bundle-fixture.js';

const FIXTURES: Record<string, string> = {
  acme: ACME_BUNDLE_YAML,
  'no agent prefix': acmeYamlWith({ agent_prefix: null }),
  'no managed version': acmeYamlWith({ managed_version: null }),
  'quoted values': acmeYamlWith({ display_name: '"Acme"', plugin_id: "'acme@acme-market'" }),
  'with comments': `# written by the host product\n${ACME_BUNDLE_YAML.replace('display_name: Acme', 'display_name: Acme # shown to people')}`,
  'bad schema': acmeYamlWith({ schema_version: '2' }),
  'bad plugin id': acmeYamlWith({ plugin_id: 'acme' }),
  'bad source': acmeYamlWith({ source: 'gitlab' }),
  'bad repo': acmeYamlWith({ repo: 'https://example.com/a/b' }),
  'bad version': acmeYamlWith({ managed_version: 'latest' }),
  'bad prefix': acmeYamlWith({ agent_prefix: 'Acme' }),
  'long name': acmeYamlWith({ display_name: 'A'.repeat(41) }),
  empty: '',
  'null managed version': acmeYamlWith({ managed_version: '~' }),
  'flow marketplace': ACME_BUNDLE_YAML.replace(
    /marketplace:\n {2}key: acme-market\n {2}source:\n {4}source: github\n {4}repo: acme-org\/acme-plugin/,
    'marketplace: { key: acme-market, source: { source: github, repo: acme-org/acme-plugin } }',
  ),
  'flow source': ACME_BUNDLE_YAML.replace(
    / {2}source:\n {4}source: github\n {4}repo: acme-org\/acme-plugin/,
    '  source: { source: github, repo: acme-org/acme-plugin }',
  ),
  'hash inside quotes': acmeYamlWith({ display_name: '"Acme # Co"' }),
  'tab in name': acmeYamlWith({ display_name: '"Ac\\tme"' }),
  'raw tab in name': acmeYamlWith({ display_name: 'Ac\tme' }),
  'dollar in name': acmeYamlWith({ display_name: 'Ac$me' }),
};

describe('the TS reader and the hook reader agree (AC-2)', () => {
  for (const [label, text] of Object.entries(FIXTURES)) {
    it(`AC-2 returns identical values for ${label}`, () => {
      expect(parseInHook(text)).toEqual(parseBundleConfigText(text));
    });
  }
});

describe('the agreed outcome of the awkward inputs (AC-2, AC-3, AC-5)', () => {
  it('AC-2 reads a null managed_version as absent and refuses flow maps, # and control characters', () => {
    expect(parseBundleConfigText(FIXTURES['null managed version']!).status).toBe('valid');
    expect(parseBundleConfigText(FIXTURES['flow marketplace']!)).toMatchObject({
      field: 'marketplace.key',
    });
    expect(parseBundleConfigText(FIXTURES['flow source']!)).toMatchObject({
      field: 'marketplace.source.source',
    });
    for (const label of [
      'hash inside quotes',
      'tab in name',
      'raw tab in name',
      'dollar in name',
    ]) {
      expect(parseBundleConfigText(FIXTURES[label]!)).toMatchObject({ field: 'display_name' });
    }
  });
});
