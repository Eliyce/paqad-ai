import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  CHECKPOINT_REFS_CHECK,
  checkpointRefsHealth,
  refspecReachesCheckpoints,
  remoteConfigRisks,
} from '@/health/checkpoint-refs-check.js';
import { HealthChecker } from '@/health/index.js';

const roots: string[] = [];

afterEach(() => {
  while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'paqad-refs-check-')));
  roots.push(dir);
  return dir;
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();
}

function repo(): string {
  const root = tempDir();
  git(root, 'init', '-q');
  git(root, 'config', 'user.email', 't@example.com');
  git(root, 'config', 'user.name', 'Test');
  git(root, 'config', 'commit.gpgsign', 'false');
  writeFileSync(join(root, 'a.txt'), 'a\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'first');
  return root;
}

function bareRemote(root: string, name = 'origin'): string {
  const bare = join(tempDir(), 'remote.git');
  git(tempDir(), 'init', '-q', '--bare', bare);
  git(root, 'remote', 'add', name, bare);
  return bare;
}

describe('refspec and mirror config (RES-2, AC-23)', () => {
  it.each([
    ['+refs/*:refs/*', true],
    ['refs/*:refs/*', true],
    ['+refs/paqad/*:refs/paqad/*', true],
    ['refs/paqad/checkpoints/x/planning:refs/paqad/checkpoints/x/planning', true],
    ['+refs/heads/*:refs/remotes/origin/*', false],
    ['refs/heads/main:refs/heads/main', false],
    ['^refs/paqad/*', false],
    [':', false],
    ['HEAD', false],
  ])('AC-23: refspec %s reaches checkpoint refs: %s', (refspec, expected) => {
    expect(refspecReachesCheckpoints(refspec)).toBe(expected);
  });

  it('AC-23: reads mirror, push and fetch keys from git config -z output', () => {
    const text = [
      'remote.origin.fetch\n+refs/heads/*:refs/remotes/origin/*',
      'remote.backup.mirror\ntrue',
      'remote.backup.fetch\n+refs/*:refs/*',
      'remote.up.push\nrefs/*:refs/*',
      'remote.off.mirror\nfalse',
      '',
    ].join('\0');
    expect(remoteConfigRisks(text)).toEqual([
      { remote: 'backup', key: 'remote.backup.mirror', value: 'true' },
      { remote: 'backup', key: 'remote.backup.fetch', value: '+refs/*:refs/*' },
      { remote: 'up', key: 'remote.up.push', value: 'refs/*:refs/*' },
    ]);
  });

  it('AC-23: doctor without the opt-in warns on mirror = true and refs/* with no network call', async () => {
    const root = repo();
    git(root, 'remote', 'add', 'origin', 'https://paqad.invalid/never-contacted.git');
    git(root, 'config', 'remote.origin.mirror', 'true');
    git(root, 'remote', 'add', 'up', join(root, 'missing-remote.git'));
    git(root, 'config', '--add', 'remote.up.push', 'refs/*:refs/*');
    const started = Date.now();
    const results = await checkpointRefsHealth(root);
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(results.map((result) => result.status)).toEqual(['warning', 'warning']);
    expect(results[0]!.detail).toContain('remote.origin.mirror = true');
    expect(results[1]!.detail).toContain('remote.up.push = refs/*:refs/*');
    expect(results.every((result) => result.name === CHECKPOINT_REFS_CHECK)).toBe(true);
    expect(JSON.stringify(results)).not.toContain('could not be reached');
  });

  it('RES-2: a plain clone setup passes and points at the opt-in check', async () => {
    const root = repo();
    bareRemote(root);
    const results = await checkpointRefsHealth(root);
    expect(results).toHaveLength(1);
    expect(results[0]!.status).toBe('pass');
    expect(results[0]!.detail).toContain('--check-remotes');
  });

  it('RES-2: outside a git repository the check passes quietly', async () => {
    const results = await checkpointRefsHealth(tempDir(), { remotes: true });
    expect(results.map((result) => result.status)).toEqual(['pass']);
  });
});

describe('opt-in remote check against a local bare remote (RES-2, AC-22)', () => {
  it('AC-22: warns and names the refs/paqad/ refs a remote holds', async () => {
    const root = repo();
    bareRemote(root);
    git(root, 'push', '-q', 'origin', 'HEAD:refs/paqad/x', 'HEAD:refs/heads/main');
    const results = await checkpointRefsHealth(root, { remotes: true });
    const warning = results.find((result) => result.status === 'warning');
    expect(warning?.detail).toContain('Remote origin holds 1 paqad ref(s)');
    expect(warning?.detail).toContain('refs/paqad/x');
    expect(warning?.detail).not.toContain('refs/heads/main');
    expect(warning?.remediation).toContain('git push origin --delete');
  });

  it('AC-22: a clean remote passes and no remote at all passes', async () => {
    const root = repo();
    expect((await checkpointRefsHealth(root, { remotes: true }))[0]!.status).toBe('pass');
    bareRemote(root);
    git(root, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
    const results = await checkpointRefsHealth(root, { remotes: true });
    expect(results.map((result) => result.status)).toEqual(['pass']);
  });

  it('AC-22: an unreachable remote is reported as info, never a failure', async () => {
    const root = repo();
    git(root, 'remote', 'add', 'gone', join(root, 'no-such-remote.git'));
    const results = await checkpointRefsHealth(root, { remotes: true });
    expect(results.map((result) => result.status)).toEqual(['info']);
    expect(results[0]!.detail).toContain('Remote gone could not be reached');
  });

  it.skipIf(process.platform === 'win32')(
    'AC-22: a remote that does not answer is given up on at the timeout',
    async () => {
      const root = repo();
      bareRemote(root, 'slow');
      git(root, 'config', 'remote.slow.uploadpack', 'sleep 20; git-upload-pack');
      const started = Date.now();
      const results = await checkpointRefsHealth(root, { remotes: true, timeoutMs: 400 });
      expect(Date.now() - started).toBeLessThan(4_000);
      expect(results.map((result) => result.status)).toEqual(['info']);
      expect(results[0]!.detail).toContain('did not answer');
    },
  );

  it('AC-22: paqad-ai doctor runs the remote check only with the opt-in', async () => {
    const root = repo();
    bareRemote(root);
    git(root, 'push', '-q', 'origin', 'HEAD:refs/paqad/x');
    const named = (checks: Array<{ name: string; status: string; detail: string }>) =>
      checks.filter((check) => check.name === CHECKPOINT_REFS_CHECK);
    const quiet = named((await new HealthChecker().run(root)).checks);
    expect(quiet.map((check) => check.status)).toEqual(['pass']);
    const asked = named((await new HealthChecker({ checkRemotes: true }).run(root)).checks);
    expect(asked.map((check) => check.status)).toEqual(['warning']);
    expect(asked[0]!.detail).toContain('refs/paqad/x');
  });
});
