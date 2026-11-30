import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

const REPO_ROOT = join(__dirname, '../../..');
const HOOK = join(REPO_ROOT, 'runtime/hooks/agent-entry-session-start.mjs');
const HAS_DIST = existsSync(join(REPO_ROOT, 'dist/health/heartbeat-files.js'));

const roots: string[] = [];
afterEach(() => {
  while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true });
});

function project(onboarded = true): string {
  const root = mkdtempSync(join(tmpdir(), 'paqad-session-heartbeat-'));
  roots.push(root);
  mkdirSync(join(root, '.paqad'), { recursive: true });
  if (onboarded) writeFileSync(join(root, '.paqad/framework-path.txt'), 'x\n');
  return root;
}

function live(root: string, name: string, body: unknown, mtimeAge = 10 * 60_000): void {
  const dir = join(root, '.paqad/session/hud');
  mkdirSync(dir, { recursive: true });
  const path = join(dir, name);
  writeFileSync(path, JSON.stringify(body));
  const seconds = (Date.now() - mtimeAge) / 1000;
  utimesSync(path, seconds, seconds);
}

function run(root: string, sessionId: string, env: Record<string, string> = {}): number | null {
  const home = join(root, 'home');
  mkdirSync(home, { recursive: true });
  return spawnSync(process.execPath, [HOOK], {
    cwd: root,
    input: JSON.stringify({ source: 'startup', session_id: sessionId }),
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH ?? '',
      HOME: home,
      USERPROFILE: home,
      PAQAD_PROJECT_ROOT: root,
      PAQAD_HOUSEKEEPING_ENABLED: 'false',
      ...env,
    },
  }).status;
}

const at = (age: number) => new Date(Date.now() - age).toISOString();

describe.skipIf(!HAS_DIST)('session start sweeps ended heartbeats (HB-5, AC-12)', () => {
  it('AC-12: removes the gone sessions .live files, keeps live ones and a crafted id, and writes its own identity', () => {
    const root = project();
    live(root, 'ses-stale.live', { session_id: 'ses-stale', written_at: at(10 * 60_000) });
    live(root, 'ses-nobeat.live', { session_id: 'ses-nobeat' });
    live(root, 'ses-starting.live', { session_id: 'ses-starting' }, 1_000);
    live(root, 'ses-fresh.live', { session_id: 'ses-fresh', written_at: at(5_000) });
    live(root, 'odd name!.live', { session_id: 'odd', written_at: at(10 * 60_000) });
    live(root, 'ses-stale.json', {});
    expect(run(root, 'ses-own', { CLAUDE_PROJECT_DIR: root })).toBe(0);
    const dir = join(root, '.paqad/session/hud');
    expect(existsSync(join(dir, 'ses-stale.live'))).toBe(false);
    expect(existsSync(join(dir, 'ses-nobeat.live'))).toBe(false);
    expect(existsSync(join(dir, 'ses-fresh.live'))).toBe(true);
    expect(existsSync(join(dir, 'ses-starting.live'))).toBe(true);
    expect(existsSync(join(dir, 'odd name!.live'))).toBe(true);
    expect(existsSync(join(dir, 'ses-stale.json'))).toBe(true);
    const own = JSON.parse(readFileSync(join(dir, 'ses-own.live'), 'utf8')) as Record<
      string,
      unknown
    >;
    expect(own).toMatchObject({ schema: 'paqad.heartbeat/1', session_id: 'ses-own' });
    expect(own.pid).toEqual(expect.any(Number));
    expect(own.host_id).toMatch(/^[0-9a-f]{32}$/);
    expect(readFileSync(join(root, '.paqad/logs/hooks.log'), 'utf8')).toContain(
      'swept ended heartbeats: ses-nobeat.live, ses-stale.live',
    );
  });

  it('AC-12: outside Claude Code it sweeps but writes no identity, and a project never onboarded is left alone', () => {
    const root = project();
    live(root, 'ses-stale.live', { session_id: 'ses-stale', written_at: at(10 * 60_000) });
    expect(run(root, 'ses-own')).toBe(0);
    expect(existsSync(join(root, '.paqad/session/hud/ses-stale.live'))).toBe(false);
    expect(existsSync(join(root, '.paqad/session/hud/ses-own.live'))).toBe(false);
    const bare = project(false);
    live(bare, 'ses-stale.live', { session_id: 'ses-stale', written_at: at(10 * 60_000) });
    expect(run(bare, 'ses-own', { CLAUDE_PROJECT_DIR: bare })).toBe(0);
    expect(existsSync(join(bare, '.paqad/session/hud/ses-stale.live'))).toBe(true);
  });
});
