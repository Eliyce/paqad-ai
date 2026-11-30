import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { planClaudeSettings } from '@/adapters/claude/team-settings.js';

import { writeBundleYaml } from '../../_helpers/bundle-fixture.js';
import { useTempRoots } from '../../_helpers/temp-roots.js';

const tempRoot = useTempRoots('paqad-identity-change-');

describe('a changed plugin id or repo is shown as it is applied (AC-12)', () => {
  it('AC-12 the settings write says old and new values, then writes the new ones', () => {
    const root = tempRoot();
    writeBundleYaml(root);
    mkdirSync(join(root, '.claude'), { recursive: true });
    writeFileSync(
      join(root, '.claude', 'settings.json'),
      JSON.stringify({
        enabledPlugins: { 'paqad@eliyce': true },
        extraKnownMarketplaces: {
          'acme-market': { source: { source: 'github', repo: 'acme-org/old-plugin' } },
        },
      }),
    );
    const said: string[] = [];
    const plan = planClaudeSettings({
      projectRoot: root,
      env: {},
      npmChain: [],
      pruneExact: new Set(),
      pruneBasenames: [],
      transform: (settings) => settings,
      say: (line) => said.push(line),
    });
    expect(said.join('\n')).toContain('plugin id changes from paqad@eliyce to acme@acme-market');
    expect(said.join('\n')).toContain(
      'marketplace repo changes from acme-org/old-plugin to acme-org/acme-plugin',
    );
    expect(plan.identityChanges).toEqual(said);
    const written = plan.files.find((file) => file.path.endsWith('settings.json'))?.content ?? '';
    expect(written).toContain('"acme@acme-market": true');
    expect(written).toContain('acme-org/acme-plugin');
    expect(written).not.toContain('paqad@eliyce');
  });
});
