import { describe, expect, it } from 'vitest';

import { ClaudeCodeAdapter, CodexCliAdapter, CursorAdapter } from '@/adapters';

import { writeBundleYaml } from '../_helpers/bundle-fixture.js';
import { useTempRoots } from '../_helpers/temp-roots.js';

const tempRoot = useTempRoots('paqad-entry-name-');
const BARE_PAQAD = /(?<![./\w$-])paqad(?![\w@-])/;

async function entry(
  adapter: { generateConfig: ClaudeCodeAdapter['generateConfig'] },
  projectRoot: string,
) {
  const files = await adapter.generateConfig({
    frameworkPath: '.paqad/framework-path.txt',
    rulesPath: 'docs/instructions/rules',
    projectRoot,
  });
  return files[0]?.content ?? '';
}

describe('agent entry files take the display name (AC-6, AC-7)', () => {
  it('AC-6 an entry file rendered for Acme names Acme and never the bare word paqad', async () => {
    const root = tempRoot();
    writeBundleYaml(root);
    for (const adapter of [new ClaudeCodeAdapter(), new CodexCliAdapter(), new CursorAdapter()]) {
      const text = await entry(adapter, root);
      expect(text).toContain('resolve the reference inside it to the Acme install directory');
      expect(text).toContain('write `▸ Acme` instead');
      expect(text).toContain(
        "dispatch this project's name instead, for example `acme:acme-planning`",
      );
      expect(text).not.toMatch(BARE_PAQAD);
    }
  });

  it('AC-7 without bundle.yaml the entry file reads paqad and has no name line', async () => {
    const text = await entry(new ClaudeCodeAdapter(), tempRoot());
    expect(text).toContain('resolve the reference inside it to the paqad install directory');
    expect(text).not.toContain('**Name:**');
    expect(text).not.toContain('**Stage agents:**');
  });
});
