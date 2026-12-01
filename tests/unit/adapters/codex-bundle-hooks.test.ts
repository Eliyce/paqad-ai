import { describe, expect, it } from 'vitest';

import { CodexCliAdapter } from '@/adapters';

import { writeBundleYaml } from '../_helpers/bundle-fixture.js';
import { useTempRoots } from '../_helpers/temp-roots.js';

const tempRoot = useTempRoots('paqad-codex-bundle-');

async function hooksJson(root: string): Promise<string> {
  const files = await new CodexCliAdapter().generateConfig({
    frameworkPath: '.paqad/framework-path.txt',
    rulesPath: 'docs/instructions/rules',
    projectRoot: root,
  });
  return files.find((file) => file.path === '.codex/hooks.json')?.content ?? '';
}

describe('Codex hooks run the bundled copy (AC-24)', () => {
  it('AC-24 every hook command points under the bundle link, the same text across plugin versions', async () => {
    const root = tempRoot();
    writeBundleYaml(root);
    const text = await hooksJson(root);
    const commands = [...text.matchAll(/"command": "([^"\\]*(?:\\.[^"\\]*)*)"/g)].map((m) => m[1]!);
    expect(commands.length).toBeGreaterThan(0);
    for (const command of commands) {
      expect(command).toContain('$HOME/.paqad-ai/bundles/acme-acme-market/current/hooks/');
    }
    expect(await hooksJson(root)).toBe(text);
    expect(text).toContain('^(acme:)?acme-');
  });
});
