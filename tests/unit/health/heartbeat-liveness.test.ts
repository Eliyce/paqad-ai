import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  HEARTBEAT_MS,
  HEARTBEAT_SCHEMA,
  HEARTBEAT_WINDOW_MS,
  judgeHeartbeat,
  parseHeartbeat,
  pidIsRunning,
  type LivenessContext,
} from '@/health/heartbeat-liveness.js';

const REPO = join(__dirname, '..', '..', '..');
const NOW = Date.parse('2026-11-30T09:00:00.000Z');
const BOOT = 'boot-a';
const HOST = 'a'.repeat(32);
const AGENT = 4242;

function fakeTable(running: number[]): (pid: number) => boolean {
  const alive = new Set(running);
  return (pid) => alive.has(pid);
}

function context(overrides: Partial<LivenessContext> = {}): LivenessContext {
  return { now: NOW, bootId: BOOT, hostId: HOST, pidAlive: fakeTable([AGENT]), ...overrides };
}

function beatAt(age: number, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schema: HEARTBEAT_SCHEMA,
    session_id: 'ses-a',
    written_at: new Date(NOW - age).toISOString(),
    pid: AGENT,
    boot_id: BOOT,
    host_id: HOST,
    ...extra,
  };
}

describe('judgeHeartbeat: the one liveness rule (HB-2, AC-6)', () => {
  it('AC-6: a fresh heartbeat on this host and boot whose pid is not running reads gone', () => {
    expect(judgeHeartbeat(beatAt(5_000), context())).toBe('alive');
    expect(judgeHeartbeat(beatAt(5_000), context({ pidAlive: fakeTable([]) }))).toBe('gone');
  });

  it('AC-6: a running pid with a heartbeat older than the window reads gone, the edge is alive', () => {
    expect(judgeHeartbeat(beatAt(HEARTBEAT_WINDOW_MS), context())).toBe('alive');
    expect(judgeHeartbeat(beatAt(HEARTBEAT_WINDOW_MS + 1), context())).toBe('gone');
    expect(judgeHeartbeat(beatAt(-1_000), context())).toBe('gone');
  });

  it('AC-6: another boot_id or host_id uses the age rule only', () => {
    const dead = fakeTable([]);
    expect(judgeHeartbeat(beatAt(5_000, { boot_id: 'boot-b' }), context({ pidAlive: dead }))).toBe(
      'alive',
    );
    expect(
      judgeHeartbeat(beatAt(5_000, { host_id: 'b'.repeat(32) }), context({ pidAlive: dead })),
    ).toBe('alive');
    expect(judgeHeartbeat(beatAt(5_000), context({ bootId: null, pidAlive: dead }))).toBe('alive');
    expect(judgeHeartbeat(beatAt(5_000), context({ hostId: null, pidAlive: dead }))).toBe('alive');
    expect(judgeHeartbeat(beatAt(HEARTBEAT_WINDOW_MS + 1, { boot_id: 'boot-b' }), context())).toBe(
      'gone',
    );
  });

  it('AC-6: missing or malformed pid or boot_id fields fall back to the age rule without throwing', () => {
    const dead = context({ pidAlive: fakeTable([]) });
    for (const extra of [
      { pid: undefined },
      { pid: 'x' },
      { pid: -3 },
      { pid: 1.5 },
      { pid: 0 },
      { boot_id: undefined },
      { boot_id: '' },
      { boot_id: 7 },
      { host_id: null },
    ]) {
      expect(judgeHeartbeat(beatAt(5_000, extra), dead)).toBe('alive');
      expect(judgeHeartbeat(beatAt(HEARTBEAT_WINDOW_MS + 1, extra), dead)).toBe('gone');
    }
    const throwing = context({
      pidAlive: () => {
        throw new Error('no process table');
      },
    });
    expect(judgeHeartbeat(beatAt(5_000), throwing)).toBe('alive');
  });

  it('AC-6: a record with no written_at, a bad time, or that is not an object reads gone', () => {
    const { written_at: _written, ...noTime } = beatAt(0);
    expect(_written).toBeDefined();
    expect(judgeHeartbeat(noTime, context())).toBe('gone');
    expect(judgeHeartbeat(beatAt(0, { written_at: 'yesterday' }), context())).toBe('gone');
    expect(judgeHeartbeat(beatAt(0, { written_at: 12 }), context())).toBe('gone');
    for (const value of [null, undefined, 'text', 3, [beatAt(0)]]) {
      expect(judgeHeartbeat(value, context())).toBe('gone');
    }
  });

  it('parses only a JSON object and never throws', () => {
    expect(parseHeartbeat(JSON.stringify(beatAt(0)))).toMatchObject({ pid: AGENT });
    expect(parseHeartbeat(null)).toBeNull();
    expect(parseHeartbeat('{not json')).toBeNull();
    expect(parseHeartbeat('[1]')).toBeNull();
    expect(parseHeartbeat('"x"')).toBeNull();
  });

  it('INV-4: the pid probe only checks existence, and reads this process as running', () => {
    expect(pidIsRunning(process.pid)).toBe(true);
  });

  it('HB-6: keeps the 60 s write and the 120 s window', () => {
    expect(HEARTBEAT_MS).toBe(60_000);
    expect(HEARTBEAT_WINDOW_MS).toBe(120_000);
  });
});

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      if (name === 'node_modules' || name === 'test') continue;
      out.push(...sourceFiles(path));
    } else if (/\.(ts|tsx|mjs)$/.test(name) && !/\.test\.(ts|tsx)$/.test(name)) {
      out.push(path);
    }
  }
  return out;
}

describe('one liveness rule in the source tree (INV-7, AC-10)', () => {
  const RULE = 'src/health/heartbeat-liveness.ts';
  const files = [
    ...sourceFiles(join(REPO, 'src')),
    ...sourceFiles(join(REPO, 'runtime', 'hooks')),
    ...sourceFiles(join(REPO, 'runtime', 'claude-plugin', 'mod')),
  ].map((path) => ({
    rel: relative(REPO, path).split('\\').join('/'),
    text: readFileSync(path, 'utf8'),
  }));

  it('AC-10: the window constant is defined only in src/health/heartbeat-liveness.ts', () => {
    const defining = files
      .filter((file) => /HEARTBEAT_WINDOW_MS\s*=/.test(file.text))
      .map((file) => file.rel);
    expect(defining).toEqual([RULE]);
  });

  it('AC-10: the hook library and the plugin band hold no window and no heartbeat age check', () => {
    const copies = files.filter(
      (file) =>
        (file.rel === 'runtime/hooks/lib/hud-heartbeat.mjs' ||
          file.rel.startsWith('runtime/claude-plugin/mod/')) &&
        (/HEARTBEAT_WINDOW/.test(file.text) || /\b120_?000\b/.test(file.text)),
    );
    expect(copies.map((file) => file.rel)).toEqual([]);
    const hookLib = files.find((file) => file.rel === 'runtime/hooks/lib/hud-heartbeat.mjs')!;
    expect(hookLib.text).not.toMatch(/heartbeatPath\([^)]*\)\)\.mtimeMs/);
    expect(hookLib.text).toContain('liveness.heartbeatAlive(');
  });

  it('AC-10: readHudAttachment reads the heartbeat through the shared rule, not its mtime', () => {
    const attachment = files.find((file) => file.rel === 'src/health/hud-attachment.ts')!;
    expect(attachment.text).toContain('heartbeatAlive(');
    expect(attachment.text).not.toContain('.live`');
  });
});
