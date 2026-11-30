import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  cleanTempDirs,
  fixture,
  git,
  run,
  tagPlugin,
  type Fixture,
} from './release-sync-harness.js';

afterEach(cleanTempDirs);

const MARKETPLACE = 'acme/plugins';

function marketplace(f: Fixture, version: string | null): string {
  const root = join(f.repo, '..');
  const bare = join(root, 'marketplace.git');
  const work = join(root, 'marketplace-work');
  git(root, ['init', '--quiet', '--bare', '-b', 'main', bare]);
  git(root, ['init', '--quiet', '-b', 'main', work]);
  mkdirSync(join(work, '.claude-plugin'));
  const entry: Record<string, unknown> = { name: 'paqad', source: './' };
  if (version) entry.version = version;
  writeFileSync(
    join(work, '.claude-plugin', 'marketplace.json'),
    `${JSON.stringify({ name: 'acme', plugins: [{ name: 'other', source: './x' }, entry] }, null, 2)}\n`,
  );
  git(work, ['add', '-A']);
  git(work, ['commit', '--quiet', '-m', 'seed']);
  git(work, ['push', '--quiet', bare, 'main']);
  return bare;
}

function check(f: Fixture, latest: string, env: Record<string, string> = {}) {
  return run(f, 'check', { FAKE_NPM_LATEST: latest, ...env });
}

function withMarketplace(bare: string, repo = MARKETPLACE): Record<string, string> {
  return {
    PAQAD_MARKETPLACE_REPO: repo,
    GIT_CONFIG_COUNT: '2',
    GIT_CONFIG_KEY_1: `url.file://${bare}.insteadOf`,
    GIT_CONFIG_VALUE_1: `https://github.com/${MARKETPLACE}.git`,
  };
}

describe.skipIf(process.platform === 'win32')(
  'release-sync check and the marketplace entry (MKT-4)',
  () => {
    it('AC-56: with the variable set, fails naming the entry when it is behind npm', () => {
      const f = fixture(['1.0.0']);
      tagPlugin(f, '1.1.0');
      const bare = marketplace(f, '1.0.0');
      const result = check(f, '1.1.0', withMarketplace(bare));
      expect(result.status).toBe(1);
      expect(result.stdout).toContain('The plugin is at 1.1.0, matching npm latest 1.1.0.');
      expect(result.stdout).toContain(
        '::error::The paqad entry in acme/plugins .claude-plugin/marketplace.json is behind npm: npm latest is 1.1.0, the entry is at 1.0.0.',
      );
    });

    it('AC-56: an entry with no version counts as behind', () => {
      const f = fixture(['1.0.0']);
      tagPlugin(f, '1.0.0');
      const result = check(f, '1.0.0', withMarketplace(marketplace(f, null)));
      expect(result.status).toBe(1);
      expect(result.stdout).toContain('the entry is at no version.');
    });

    it('AC-56: passes when the entry matches npm latest', () => {
      const f = fixture(['1.0.0']);
      tagPlugin(f, '1.0.0');
      const result = check(f, '1.0.0', withMarketplace(marketplace(f, '1.0.0')));
      expect(result.status, result.stdout + result.stderr).toBe(0);
      expect(result.stdout).toContain(
        'The paqad entry in acme/plugins is at 1.0.0, matching npm latest 1.0.0.',
      );
    });

    it('AC-55: an invalid variable fails the check instead of being ignored', () => {
      const f = fixture(['1.0.0']);
      tagPlugin(f, '1.0.0');
      const result = check(f, '1.0.0', { PAQAD_MARKETPLACE_REPO: 'acme' });
      expect(result.status).toBe(1);
      expect(result.stdout).toContain(
        '::error::PAQAD_MARKETPLACE_REPO must be a GitHub repository as owner/name',
      );
    });

    it('AC-54: with the variable unset or empty, the output is unchanged and the marketplace repo is never read', () => {
      const f = fixture(['1.0.0']);
      tagPlugin(f, '1.0.0');
      const unreachable = {
        GIT_CONFIG_COUNT: '2',
        GIT_CONFIG_KEY_1: `url.file://${join(f.repo, '..', 'missing.git')}.insteadOf`,
        GIT_CONFIG_VALUE_1: `https://github.com/${MARKETPLACE}.git`,
      };
      for (const env of [unreachable, { ...unreachable, PAQAD_MARKETPLACE_REPO: '' }]) {
        const result = check(f, '1.0.0', env);
        expect(result.status, result.stdout + result.stderr).toBe(0);
        expect(result.stdout).toBe('The plugin is at 1.0.0, matching npm latest 1.0.0.\n');
      }
      const behind = check(f, '1.1.0', unreachable);
      expect(behind.status).toBe(1);
      expect(behind.stdout).toBe(
        '::error::The Claude Code plugin is behind npm: npm latest is 1.1.0, the newest tag in Eliyce/paqad-claude-plugin is 1.0.0. Run the Release workflow on main to publish it.\n',
      );
    });
  },
);
