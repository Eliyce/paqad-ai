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
};

describe('the TS reader and the hook reader agree (AC-2)', () => {
  for (const [label, text] of Object.entries(FIXTURES)) {
    it(`AC-2 returns identical values for ${label}`, () => {
      expect(parseInHook(text)).toEqual(parseBundleConfigText(text));
    });
  }
});
