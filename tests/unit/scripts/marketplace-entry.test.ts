import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  MARKETPLACE_FILE,
  MARKETPLACE_PLUGIN_REPO,
  MARKETPLACE_UNSET_NOTICE,
  MarketplaceRefusal,
  assertOnlyOwnEntryChanged,
  entrySource,
  entryVersion,
  isEntryLive,
  marketplaceRepo,
  publishEntry,
  updateEntryText,
  withPushToken,
} from '../../../scripts/lib/marketplace-entry.mjs';
import { PLUGIN_REPO } from '../../../scripts/assemble-plugin.mjs';
import { PLUGIN_MARKETPLACE_REPO } from '@/install/plugin-settings-keys.js';

const SCRIPT = resolve('scripts/marketplace-entry.mjs');
const REPO = 'acme/plugins';
const REMOTE = `https://github.com/${REPO}.git`;
const dirs: string[] = [];

afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'paqad-marketplace-test-'));
  dirs.push(dir);
  return dir;
}

const OTHER_FIRST = `{
      "name": "lint-helper",
      "source": { "source": "github", "repo": "acme/lint-helper" },
      "version": "2.0.0",
      "description": "Keeps   odd   spacing"
    }`;
const OTHER_LAST = `{"name":"notes","source":"./notes","keywords":["a","b"]}`;

function fixtureFile(
  paqad = '{\n      "name": "paqad",\n      "source": "./",\n      "version": "1.0.0"\n    }',
) {
  return `{
  "name": "acme",
  "owner": { "name": "Acme" },
  "plugins": [
    ${OTHER_FIRST},
    ${paqad},
    ${OTHER_LAST}
  ]
}
`;
}

function gitEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH,
    HOME: tmpdir(),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'test',
    GIT_AUTHOR_EMAIL: 'test@example.com',
    GIT_COMMITTER_NAME: 'test',
    GIT_COMMITTER_EMAIL: 'test@example.com',
    ...extra,
  };
}

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', env: gitEnv() }).trim();
}

function marketplaceRemote(text = fixtureFile()) {
  const root = tempDir();
  const bare = join(root, 'marketplace.git');
  const work = join(root, 'work');
  git(root, ['init', '--quiet', '--bare', '-b', 'main', bare]);
  git(root, ['init', '--quiet', '-b', 'main', work]);
  mkdirSync(join(work, '.claude-plugin'));
  writeFileSync(join(work, MARKETPLACE_FILE), text);
  git(work, ['add', '-A']);
  git(work, ['commit', '--quiet', '-m', 'seed']);
  git(work, ['push', '--quiet', bare, 'main']);
  const env = gitEnv({
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: `url.file://${bare}.insteadOf`,
    GIT_CONFIG_VALUE_0: REMOTE,
  });
  return { root, bare, work, env };
}

function remoteFile(bare: string): string {
  return git(bare, ['show', `main:${MARKETPLACE_FILE}`]) + '\n';
}

function commitCount(bare: string): number {
  return Number(git(bare, ['rev-list', '--count', 'main']));
}

function runScript(args: string[], env: NodeJS.ProcessEnv) {
  return spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', env });
}

describe('the marketplace entry update (MKT-1)', () => {
  it('AC-53: changes only the paqad entry, keeps every other byte, and a second run for the same tag changes nothing', () => {
    const before = fixtureFile();
    const first = updateEntryText(before, { version: '1.4.0' });
    expect(first.changed).toBe(true);
    expect(first.text).toContain(OTHER_FIRST);
    expect(first.text).toContain(OTHER_LAST);
    expect(first.text.startsWith(before.slice(0, before.indexOf('{\n      "name": "paqad"')))).toBe(
      true,
    );
    const parsed = JSON.parse(first.text) as { plugins: Array<Record<string, unknown>> };
    expect(parsed.plugins[1]).toEqual({
      name: 'paqad',
      source: { source: 'github', repo: MARKETPLACE_PLUGIN_REPO, ref: 'v1.4.0' },
      version: '1.4.0',
    });
    expect(isEntryLive(first.text, { version: '1.4.0' })).toBe(true);
    const second = updateEntryText(first.text, { version: '1.4.0' });
    expect(second).toMatchObject({ changed: false, text: first.text });
  });

  it('AC-53: keeps the entry key order and adds a missing version right after its source', () => {
    const paqad = '{ "name": "paqad", "category": "governance", "source": "./" }';
    const result = updateEntryText(fixtureFile(paqad), { version: '2.0.0' });
    const entry = (JSON.parse(result.text) as { plugins: Array<Record<string, unknown>> })
      .plugins[1]!;
    expect(Object.keys(entry)).toEqual(['name', 'category', 'source', 'version']);
    expect(entryVersion(result.text)).toBe('2.0.0');
  });

  it('AC-55: refuses a result that would change another plugin entry', () => {
    const before = fixtureFile();
    const after = updateEntryText(before, { version: '1.4.0' }).text.replace(
      'Keeps   odd   spacing',
      'Keeps odd spacing',
    );
    expect(() => assertOnlyOwnEntryChanged(before, after)).toThrow(MarketplaceRefusal);
    expect(() => assertOnlyOwnEntryChanged(before, after)).toThrow(/more than the paqad entry/);
  });

  it('AC-55: refuses a file with no paqad entry, two paqad entries or no plugins list', () => {
    const none = fixtureFile('{ "name": "other", "source": "./" }');
    expect(() => updateEntryText(none, { version: '1.0.0' })).toThrow(/no entry named paqad/);
    const two = fixtureFile(
      '{ "name": "paqad", "source": "./" }, { "name": "paqad", "source": "./x" }',
    );
    expect(() => updateEntryText(two, { version: '1.0.0' })).toThrow(/2 entries named paqad/);
    expect(() => updateEntryText('{"name":"x"}', { version: '1.0.0' })).toThrow(/no plugins list/);
    expect(() => updateEntryText('not json', { version: '1.0.0' })).toThrow(/not valid JSON/);
  });

  it('AC-55: accepts owner/name only, and treats an empty variable as unset', () => {
    expect(marketplaceRepo({ PAQAD_MARKETPLACE_REPO: 'acme/plugins' })).toBe('acme/plugins');
    expect(marketplaceRepo({ PAQAD_MARKETPLACE_REPO: '' })).toBeNull();
    expect(marketplaceRepo({})).toBeNull();
    for (const bad of [
      'acme',
      'acme/plugins/extra',
      'https://github.com/acme/plugins',
      '-acme/plugins',
      'acme/..',
      'acme/plugins.git',
      'acme/plu gins',
      'acme/plugins;rm',
    ]) {
      expect(() => marketplaceRepo({ PAQAD_MARKETPLACE_REPO: bad }), bad).toThrow(
        /must be a GitHub repository as owner\/name/,
      );
    }
  });

  it('MKT-1: passes the push token as a header after any git config already set, never in the URL', () => {
    const env = withPushToken(
      { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'a', GIT_CONFIG_VALUE_0: 'b' },
      'secret',
    );
    expect(env.GIT_CONFIG_COUNT).toBe('2');
    expect(env.GIT_CONFIG_KEY_1).toBe('http.https://github.com/.extraheader');
    expect(env.GIT_CONFIG_VALUE_1).toBe(
      `AUTHORIZATION: basic ${Buffer.from('x-access-token:secret').toString('base64')}`,
    );
  });

  it('MKT-2 MKT-3: install code and the plugin repo keep their own marketplace; nothing switches in this change', () => {
    expect(MARKETPLACE_PLUGIN_REPO).toBe(PLUGIN_REPO);
    expect(PLUGIN_MARKETPLACE_REPO).toBe(PLUGIN_REPO);
    expect(entrySource('1.0.0')).toEqual({
      source: 'github',
      repo: PLUGIN_REPO,
      ref: 'v1.0.0',
    });
  });
});

describe.skipIf(process.platform === 'win32')('the marketplace entry release step', () => {
  it('AC-54: with the variable unset it logs one notice, runs no git and exits 0', () => {
    const bin = tempDir();
    const calls = join(bin, 'calls');
    writeFileSync(join(bin, 'git'), `#!/bin/sh\necho "$@" >> "${calls}"\nexit 1\n`);
    chmodSync(join(bin, 'git'), 0o755);
    for (const value of [undefined, '']) {
      const env = gitEnv({ PATH: `${bin}${delimiter}${process.env.PATH}` });
      if (value !== undefined) env.PAQAD_MARKETPLACE_REPO = value;
      const result = runScript(['release'], env);
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toBe(`${MARKETPLACE_UNSET_NOTICE}\n`);
    }
    expect(() => readFileSync(calls, 'utf8')).toThrow();
  });

  it('AC-54: a dry run prints the new entry and pushes nothing', () => {
    const remote = marketplaceRemote();
    const before = remoteFile(remote.bare);
    const result = runScript(['release', '--dry-run'], {
      ...remote.env,
      PAQAD_MARKETPLACE_REPO: REPO,
      RELEASED_VERSION: '1.4.0',
    });
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(result.stdout).toContain(
      `Dry run: the paqad entry in ${REPO} would point at ${MARKETPLACE_PLUGIN_REPO} v1.4.0:`,
    );
    expect(result.stdout).toContain('"ref": "v1.4.0"');
    expect(remoteFile(remote.bare)).toBe(before);
    expect(commitCount(remote.bare)).toBe(1);
  });

  it('AC-55: an invalid variable fails before any git call and writes nothing', () => {
    const remote = marketplaceRemote();
    const result = runScript(['release'], {
      ...remote.env,
      PAQAD_MARKETPLACE_REPO: 'not a repo',
      PAQAD_MARKETPLACE_PUSH_TOKEN: 'token',
      RELEASED_VERSION: '1.4.0',
    });
    expect(result.status).toBe(1);
    expect(result.stdout).toContain(
      '::error::PAQAD_MARKETPLACE_REPO must be a GitHub repository as owner/name',
    );
    expect(commitCount(remote.bare)).toBe(1);
  });

  it('MKT-1: fails without the dedicated token and names it', () => {
    const remote = marketplaceRemote();
    const result = runScript(['release'], {
      ...remote.env,
      PAQAD_MARKETPLACE_REPO: REPO,
      RELEASED_VERSION: '1.4.0',
    });
    expect(result.status).toBe(1);
    expect(result.stdout).toContain(
      '::error::PAQAD_MARKETPLACE_PUSH_TOKEN is not set. Add a fine-grained token that can write contents of acme/plugins only, as a secret of the marketplace-release environment',
    );
    expect(commitCount(remote.bare)).toBe(1);
  });

  it('AC-53 MKT-3: pushes one commit, reads the entry back as live, and a re-run for the same tag commits nothing', () => {
    const remote = marketplaceRemote();
    const env = {
      ...remote.env,
      PAQAD_MARKETPLACE_REPO: REPO,
      PAQAD_MARKETPLACE_PUSH_TOKEN: 'token',
      RELEASED_VERSION: '1.4.0',
    };
    const first = runScript(['release'], env);
    expect(first.status, first.stdout + first.stderr).toBe(0);
    expect(first.stdout).toContain(`The paqad entry in ${REPO} reads back at v1.4.0; it is live.`);
    expect(commitCount(remote.bare)).toBe(2);
    expect(git(remote.bare, ['log', '-1', '--format=%s', 'main'])).toBe('paqad v1.4.0');
    const after = remoteFile(remote.bare);
    expect(after).toContain(OTHER_FIRST);
    expect(after).toContain(OTHER_LAST);
    const second = runScript(['release'], env);
    expect(second.status, second.stdout + second.stderr).toBe(0);
    expect(second.stdout).toContain('already points at');
    expect(commitCount(remote.bare)).toBe(2);
    expect(remoteFile(remote.bare)).toBe(after);
  });

  it('MKT-1: on a rejected push it reads the file again and keeps the other change', () => {
    const remote = marketplaceRemote();
    const logs: string[] = [];
    const outcome = publishEntry({
      repo: REPO,
      version: '1.4.0',
      env: remote.env,
      log: (line: string) => logs.push(line),
      beforePush: (attempt: number) => {
        if (attempt !== 1) return;
        const text = readFileSync(join(remote.work, MARKETPLACE_FILE), 'utf8');
        writeFileSync(
          join(remote.work, MARKETPLACE_FILE),
          text.replace('"name": "acme"', '"name": "acme-tools"'),
        );
        git(remote.work, ['commit', '--quiet', '-am', 'rename the marketplace']);
        git(remote.work, ['push', '--quiet', remote.bare, 'main']);
      },
    });
    expect(outcome).toEqual({ changed: true, pushed: true, attempt: 2 });
    expect(logs.some((line) => line.includes('moved during the update'))).toBe(true);
    const final = remoteFile(remote.bare);
    expect(final).toContain('"name": "acme-tools"');
    expect(isEntryLive(final, { version: '1.4.0' })).toBe(true);
    expect(commitCount(remote.bare)).toBe(3);
  });
});
