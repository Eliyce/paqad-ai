import {
  existsSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { writeFrameworkMetadata } from '@/onboarding/manifest-writer.js';

import {
  bundleLinkPath,
  checksOffWarning,
  keepManagedVersion,
  readMinimumVersion,
  repointBundleLink,
  writeMinimumVersion,
} from '../../../runtime/hooks/lib/bundle-session.mjs';
import { bundleSessionStart } from '../../../runtime/hooks/plugin-session-start.mjs';
import { acmeYamlWith, fakePluginRoot, writeBundleYaml } from '../_helpers/bundle-fixture.js';
import { useTempRoots } from '../_helpers/temp-roots.js';

const tempRoot = useTempRoots('paqad-bundle-session-');

function dataCopy(home: string): string {
  const dir = join(home, '.claude', 'plugins', 'data', 'acme-acme-market', 'runtime');
  mkdirSync(dir, { recursive: true });
  return dir;
}

describe('the bundle framework link (B3)', () => {
  it('AC-17 onboarding writes the bundle link, never a variable or an absolute path', () => {
    const root = tempRoot();
    writeBundleYaml(root);
    writeFrameworkMetadata(root, '1.0.0');
    const text = readFileSync(join(root, '.paqad', 'framework-path.txt'), 'utf8').trim();
    expect(text).toBe('~/.paqad-ai/bundles/acme-acme-market/current');
    expect(text).not.toContain('$');
  });

  it('AC-18 Claude and Codex session starts repoint the bundle link and leave the machine link alone', () => {
    const home = tempRoot();
    const root = tempRoot();
    writeBundleYaml(root);
    const pluginRoot = fakePluginRoot(home);
    mkdirSync(join(pluginRoot, 'runtime'), { recursive: true });
    writeFileSync(
      join(pluginRoot, 'package.json'),
      JSON.stringify({ name: 'paqad-ai', version: '1.0.0' }),
    );
    const data = dataCopy(home);
    for (const env of [
      {
        HOME: home,
        CLAUDE_PLUGIN_ROOT: pluginRoot,
        CLAUDE_PLUGIN_DATA: join(data, '..'),
        CLAUDE_PROJECT_DIR: root,
      },
      {
        HOME: home,
        PLUGIN_ROOT: pluginRoot,
        PLUGIN_DATA: join(data, '..'),
        CLAUDE_PROJECT_DIR: root,
      },
    ]) {
      const mode = bundleSessionStart(pluginRoot, env, undefined, { print: () => {} });
      expect(mode).toBe('bundled');
      expect(existsSync(bundleLinkPath('acme@acme-market', home))).toBe(true);
    }
    expect(existsSync(join(home, '.paqad-ai', 'current'))).toBe(false);
  });

  it('AC-19 a hostile plugin id keeps the link under bundles', () => {
    const home = tempRoot();
    const link = bundleLinkPath('../../x@y/z', home);
    expect(link.startsWith(join(home, '.paqad-ai', 'bundles'))).toBe(true);
    expect(link).not.toContain('..');
  });

  it('AC-20 two repoints at once leave a complete, live link', () => {
    const home = tempRoot();
    const a = dataCopy(home);
    const b = join(home, 'other-copy');
    mkdirSync(b);
    for (let i = 0; i < 20; i += 1) {
      repointBundleLink('acme@acme-market', i % 2 ? a : b, home);
      repointBundleLink('acme@acme-market', i % 2 ? b : a, home);
      expect(existsSync(realpathSync(bundleLinkPath('acme@acme-market', home)))).toBe(true);
    }
    expect([a, b]).toContain(readlinkSync(bundleLinkPath('acme@acme-market', home)));
  });

  it('AC-21 a link with no target warns Checks are off: Acme missing once per session, again next session', () => {
    const home = tempRoot();
    const root = tempRoot();
    writeBundleYaml(root);
    writeFileSync(
      join(root, '.paqad', 'framework-path.txt'),
      '~/.paqad-ai/bundles/acme-acme-market/current\n',
    );
    expect(checksOffWarning(root, 'ses-1', home)).toMatch(/^Checks are off: Acme missing\./);
    expect(checksOffWarning(root, 'ses-1', home)).toBeNull();
    expect(checksOffWarning(root, 'ses-2', home)).toMatch(/^Checks are off: Acme missing/);
  });

  it('AC-23 a disabled project shows no checks-off warning at session start', () => {
    const home = tempRoot();
    const root = tempRoot();
    writeBundleYaml(root);
    writeFileSync(join(root, '.paqad', 'configs', 'paqad.yaml'), 'paqad_enable: false\n');
    writeFileSync(join(root, '.paqad', '.config'), 'paqad_enable=false\n');
    const printed: string[] = [];
    bundleSessionStart(
      fakePluginRoot(home),
      { HOME: home, CLAUDE_PROJECT_DIR: root, PAQAD_DISABLED: '1' },
      undefined,
      {
        print: (line: string) => printed.push(line),
      },
    );
    expect(printed.join('\n')).not.toContain('Checks are off');
  });
});

describe('the managed version (B4)', () => {
  it('AC-27 a hand-edited pin is reset to managed_version with a warning naming Acme', () => {
    const root = tempRoot();
    writeBundleYaml(root);
    writeMinimumVersion(root, '2.1.0');
    const lines = keepManagedVersion(root, '2.0.0');
    expect(readMinimumVersion(root)).toBe('2.0.0');
    expect(lines[0]).toBe(
      'Acme manages the engine version: updates.minimum_version was 2.1.0, reset to 2.0.0.',
    );
  });

  it('AC-28 an older managed version warns naming both and only an exact semver is written', () => {
    const root = tempRoot();
    writeBundleYaml(root);
    const lines = keepManagedVersion(root, '2.3.0');
    expect(lines.at(-1)).toContain('2.0.0');
    expect(lines.at(-1)).toContain('2.3.0');
    expect(writeMinimumVersion(root, '2.0.0 && rm -rf ~')).toBe(false);
    expect(readMinimumVersion(root)).toBe('2.0.0');
  });

  it('AC-30 removing bundle.yaml keeps the pin and says how to clear it', () => {
    const root = tempRoot();
    const path = writeBundleYaml(root);
    keepManagedVersion(root, '2.0.0');
    writeFileSync(path, acmeYamlWith({ schema_version: '9' }));
    const lines = keepManagedVersion(root, '2.0.0');
    expect(readMinimumVersion(root)).toBe('2.0.0');
    expect(lines).toEqual([
      'The version is still fixed at 2.0.0 by updates.minimum_version. Clear it with paqad-ai config set updates.minimum_version latest if you no longer want it.',
    ]);
  });
});
