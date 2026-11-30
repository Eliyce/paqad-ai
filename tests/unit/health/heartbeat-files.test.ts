import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

import Ajv from 'ajv';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  heartbeatAlive,
  heartbeatVerdict,
  localLivenessContext,
  readHeartbeat,
  recordHookHeartbeat,
  sweepGoneHeartbeats,
} from '@/health/heartbeat-files.js';
import {
  SHELL_NAMES,
  agentPid,
  currentBootId,
  ensureHostId,
  hostIdPath,
  isShellName,
  readBootId,
  readHostId,
  systemProcessLookup,
  type ProcessInfo,
} from '@/health/heartbeat-identity.js';
import {
  HEARTBEAT_SCHEMA,
  HEARTBEAT_WINDOW_MS,
  judgeHeartbeat,
} from '@/health/heartbeat-liveness.js';
import { hudHeartbeatPath } from '@/hud/files.js';

import { heartbeatText } from '../../../runtime/claude-plugin/mod/model.ts';

const REPO = join(__dirname, '..', '..', '..');
const NOW = Date.parse('2026-11-30T09:00:00.000Z');
const BOOT = 'boot-a';
const HOST = 'c'.repeat(32);
const AGENT = 5100;

let root: string;
let home: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'paqad-heartbeat-files-'));
  home = mkdtempSync(join(tmpdir(), 'paqad-heartbeat-home-'));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

function tree(rows: Record<number, ProcessInfo>): (pid: number) => ProcessInfo | null {
  return (pid) => rows[pid] ?? null;
}

function pluginBeat(sessionId: string, at: number): void {
  const path = hudHeartbeatPath(root, sessionId);
  const previous = existsSync(path) ? readFileSync(path, 'utf8') : null;
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, heartbeatText(previous, sessionId, at));
}

function liveFile(name: string, body: unknown, mtimeAge?: number): string {
  const dir = join(root, '.paqad/session/hud');
  mkdirSync(dir, { recursive: true });
  const path = join(dir, name);
  writeFileSync(path, typeof body === 'string' ? body : JSON.stringify(body));
  if (mtimeAge !== undefined) {
    const seconds = (NOW - mtimeAge) / 1000;
    utimesSync(path, seconds, seconds);
  }
  return path;
}

describe('the agent pid behind the hook (HB-1, AC-7)', () => {
  const HOOK_PARENT = 7001;

  it.each(SHELL_NAMES)(
    'AC-7: with CLAUDE_PID absent, a hook run under %s records the agent pid',
    (shell) => {
      const lookup = tree({
        [HOOK_PARENT]: { ppid: AGENT, name: shell },
        [AGENT]: { ppid: 1, name: 'claude' },
      });
      expect(agentPid({}, { ppid: HOOK_PARENT, lookup })).toBe(AGENT);
    },
  );

  it('AC-7: walks past nested wrappers, Windows names and login shells', () => {
    const lookup = tree({
      7001: { ppid: 7002, name: 'C:\\Windows\\System32\\cmd.exe' },
      7002: { ppid: 7003, name: 'PowerShell.exe' },
      7003: { ppid: 7004, name: 'pwsh.exe' },
      7004: { ppid: 7005, name: '-zsh' },
      7005: { ppid: 7006, name: '/bin/bash' },
      7006: { ppid: AGENT, name: '/usr/bin/fish' },
      [AGENT]: { ppid: 1, name: 'node' },
    });
    expect(agentPid({}, { ppid: 7001, lookup })).toBe(AGENT);
  });

  it('AC-7: the hook records that pid, and the same pid on a new boot_id reads gone', () => {
    const lookup = tree({
      [HOOK_PARENT]: { ppid: AGENT, name: 'dash' },
      [AGENT]: { ppid: 1, name: 'claude' },
    });
    const record = recordHookHeartbeat(root, 'ses-a', {
      env: {},
      bootId: BOOT,
      hostId: HOST,
      ppid: HOOK_PARENT,
      lookup,
    });
    expect(record).toMatchObject({ pid: AGENT, boot_id: BOOT, host_id: HOST });
    pluginBeat('ses-a', NOW);
    const written = readHeartbeat(root, 'ses-a');
    expect(written?.pid).toBe(AGENT);
    const reused = () => true;
    expect(
      judgeHeartbeat(written, {
        now: NOW + 10 * 60_000,
        bootId: 'boot-b',
        hostId: HOST,
        pidAlive: reused,
      }),
    ).toBe('gone');
    expect(
      judgeHeartbeat(written, {
        now: NOW + 5_000,
        bootId: BOOT,
        hostId: HOST,
        pidAlive: () => false,
      }),
    ).toBe('gone');
  });

  it('AC-7: CLAUDE_PID wins when it is a positive integer, and is ignored otherwise', () => {
    const lookup = tree({ [HOOK_PARENT]: { ppid: AGENT, name: 'sh' } });
    expect(agentPid({ CLAUDE_PID: '9001' }, { ppid: HOOK_PARENT, lookup })).toBe(9001);
    for (const bad of ['', ' ', 'abc', '-4', '0', '1.5']) {
      expect(agentPid({ CLAUDE_PID: bad }, { ppid: HOOK_PARENT, lookup })).toBe(AGENT);
    }
  });

  it('stops at the shell when the process table is unreadable, orphaned or loops', () => {
    expect(agentPid({}, { ppid: HOOK_PARENT, lookup: () => null })).toBe(HOOK_PARENT);
    expect(
      agentPid({}, { ppid: HOOK_PARENT, lookup: tree({ [HOOK_PARENT]: { ppid: 1, name: 'sh' } }) }),
    ).toBe(HOOK_PARENT);
    expect(
      agentPid(
        {},
        { ppid: HOOK_PARENT, lookup: tree({ [HOOK_PARENT]: { ppid: HOOK_PARENT, name: 'sh' } }) },
      ),
    ).toBe(HOOK_PARENT);
    expect(agentPid({}, { ppid: 0, lookup: () => null })).toBeNull();
    const ring = tree({ 1: { ppid: 2, name: 'sh' }, 2: { ppid: 3, name: 'sh' } });
    const deep = (pid: number) => ring(pid) ?? { ppid: pid + 1, name: 'bash' };
    expect(agentPid({}, { ppid: 3, lookup: deep })).toBe(11);
  });

  it('knows the shells and nothing else', () => {
    expect(isShellName('/bin/zsh')).toBe(true);
    expect(isShellName('claude')).toBe(false);
    expect(isShellName('node.exe')).toBe(false);
    expect(isShellName('')).toBe(false);
  });

  it('reads the process table with ps, or the CIM query on Windows, and never through a shell', () => {
    const calls: Array<[string, string[]]> = [];
    const run = (file: string, args: string[]) => {
      calls.push([file, args]);
      return file === 'ps' ? '  812 /bin/zsh\n' : '812 pwsh.exe\r\n';
    };
    expect(systemProcessLookup('darwin', run)(900)).toEqual({ ppid: 812, name: '/bin/zsh' });
    expect(systemProcessLookup('win32', run)(900)).toEqual({ ppid: 812, name: 'pwsh.exe' });
    expect(calls[0]).toEqual(['ps', ['-o', 'ppid=', '-o', 'comm=', '-p', '900']]);
    expect(calls[1]![0]).toBe('powershell');
    expect(systemProcessLookup('linux', () => null)(900)).toBeNull();
    expect(systemProcessLookup('linux', () => 'garbage')(900)).toBeNull();
    expect(systemProcessLookup('linux', run)(-1)).toBeNull();
  });
});

describe('the boot id and the host id (HB-1)', () => {
  it('reads the boot id per platform', () => {
    expect(readBootId({ platform: 'linux', readFile: () => '2f1c-77\n' })).toBe('2f1c-77');
    expect(
      readBootId({
        platform: 'darwin',
        run: (file, args) =>
          file === 'sysctl' && args.join(' ') === '-n kern.bootsessionuuid' ? 'ABC-1\n' : null,
      }),
    ).toBe('ABC-1');
    const windows = (now: number, up: number) =>
      readBootId({ platform: 'win32', now: () => now, uptimeSeconds: () => up });
    expect(windows(NOW, 3600)).toBe(windows(NOW + 10_000, 3610.4));
    expect(windows(NOW, 3600)).not.toBe(windows(NOW, 7200));
  });

  it('gives no boot id when the source is missing, empty or fails', () => {
    expect(
      readBootId({
        platform: 'linux',
        readFile: () => {
          throw new Error('ENOENT');
        },
      }),
    ).toBeNull();
    expect(readBootId({ platform: 'linux', readFile: () => '  ' })).toBeNull();
    expect(readBootId({ platform: 'darwin', run: () => null })).toBeNull();
    expect(readBootId({ platform: 'win32', uptimeSeconds: () => Number.NaN })).toBeNull();
    expect(readBootId({ platform: 'aix' })).toBeNull();
  });

  it('reads this machine boot id once per process', () => {
    expect(currentBootId()).toBe(currentBootId());
  });

  it('makes a 128-bit host id once, owner-only, in the paqad home, and keeps it', () => {
    expect(readHostId(home)).toBeNull();
    const id = ensureHostId(home);
    expect(id).toMatch(/^[0-9a-f]{32}$/);
    expect(ensureHostId(home)).toBe(id);
    expect(readHostId(home)).toBe(id);
    expect(hostIdPath(home)).toBe(join(home, '.paqad-ai', 'host-id'));
    if (process.platform !== 'win32') {
      expect(statSync(hostIdPath(home)).mode & 0o777).toBe(0o600);
    }
  });

  it('replaces a damaged host id file, and gives none when the home cannot be written', () => {
    mkdirSync(join(home, '.paqad-ai'), { recursive: true });
    writeFileSync(hostIdPath(home), 'not-an-id\n');
    const id = ensureHostId(home);
    expect(id).toMatch(/^[0-9a-f]{32}$/);
    expect(readHostId(home)).toBe(id);
    const blocked = join(home, 'blocked');
    writeFileSync(blocked, 'a file, not a folder');
    expect(ensureHostId(blocked)).toBeNull();
  });
});

describe('the hook writes the identity and the plugin keeps it (HB-1, AC-11)', () => {
  it('AC-11: the plugin beat keeps pid, boot_id and host_id and advances written_at and mtime', () => {
    recordHookHeartbeat(root, 'ses-a', { pid: AGENT, bootId: BOOT, hostId: HOST });
    const path = hudHeartbeatPath(root, 'ses-a');
    const before = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
    expect(before).toEqual({
      schema: HEARTBEAT_SCHEMA,
      session_id: 'ses-a',
      pid: AGENT,
      boot_id: BOOT,
      host_id: HOST,
    });
    const old = new Date(Date.now() - 10 * 60_000);
    utimesSync(path, old, old);
    pluginBeat('ses-a', NOW);
    const after = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
    expect(after).toMatchObject({ pid: AGENT, boot_id: BOOT, host_id: HOST });
    expect(after.written_at).toBe(new Date(NOW).toISOString());
    expect(statSync(path).mtimeMs).toBeGreaterThan(old.getTime());
  });

  it('AC-11: a later hook write keeps the plugin written_at and any field it does not know', () => {
    pluginBeat('ses-a', NOW);
    const path = hudHeartbeatPath(root, 'ses-a');
    writeFileSync(
      path,
      JSON.stringify({ ...JSON.parse(readFileSync(path, 'utf8')), later_field: 1 }),
    );
    recordHookHeartbeat(root, 'ses-a', { pid: AGENT, bootId: BOOT, hostId: HOST });
    expect(readHeartbeat(root, 'ses-a')).toMatchObject({
      written_at: new Date(NOW).toISOString(),
      later_field: 1,
      pid: AGENT,
    });
  });

  it('AC-11: the plugin beat drops another session id and survives a damaged file', () => {
    expect(JSON.parse(heartbeatText('{"session_id":"ses-b","pid":3}', 'ses-a', NOW))).toEqual({
      schema: HEARTBEAT_SCHEMA,
      session_id: 'ses-a',
      written_at: new Date(NOW).toISOString(),
    });
    for (const damaged of ['{nope', '[]', 'null', null]) {
      expect(JSON.parse(heartbeatText(damaged, 'ses-a', NOW)).session_id).toBe('ses-a');
    }
  });

  it('skips the write while its identity is current, and rewrites when forced or the pid ended', () => {
    const options = { pid: AGENT, bootId: BOOT, hostId: HOST, pidAlive: () => true };
    expect(recordHookHeartbeat(root, 'ses-a', options)).not.toBeNull();
    expect(recordHookHeartbeat(root, 'ses-a', options)).toBeNull();
    expect(recordHookHeartbeat(root, 'ses-a', { ...options, force: true })).not.toBeNull();
    expect(
      recordHookHeartbeat(root, 'ses-a', { ...options, pid: AGENT + 1, pidAlive: () => false }),
    ).toMatchObject({ pid: AGENT + 1 });
    expect(recordHookHeartbeat(root, 'ses-a', { ...options, bootId: 'boot-b' })).toMatchObject({
      boot_id: 'boot-b',
    });
    expect(
      recordHookHeartbeat(root, 'ses-a', {
        ...options,
        pidAlive: () => {
          throw new Error('probe failed');
        },
      }),
    ).not.toBeNull();
  });

  it('writes what it knows when the pid, boot or host is unknown, and nothing for no session', () => {
    expect(recordHookHeartbeat(root, 'ses-a', { pid: null, bootId: null, hostId: null })).toEqual({
      schema: HEARTBEAT_SCHEMA,
      session_id: 'ses-a',
    });
    expect(recordHookHeartbeat(root, '', { pid: AGENT })).toBeNull();
    expect(recordHookHeartbeat(root, '  ', { pid: AGENT })).toBeNull();
  });

  it('makes the host id in the paqad home when the hook writes', () => {
    const record = recordHookHeartbeat(root, 'ses-a', { pid: AGENT, bootId: BOOT });
    expect(record?.host_id).toBe(readHostId(homedir()));
  });
});

describe('readers judge through the one rule (HB-4)', () => {
  it('HB-4: heartbeatVerdict reads the file and applies the rule with this machine identity', () => {
    recordHookHeartbeat(root, 'ses-a', { pid: AGENT, bootId: BOOT, hostId: HOST });
    expect(heartbeatVerdict(root, 'ses-a', NOW, { bootId: BOOT, hostId: HOST })).toBe('gone');
    pluginBeat('ses-a', NOW);
    const same = { bootId: BOOT, hostId: HOST };
    expect(heartbeatAlive(root, 'ses-a', NOW, { ...same, pidAlive: () => true })).toBe(true);
    expect(heartbeatAlive(root, 'ses-a', NOW, { ...same, pidAlive: () => false })).toBe(false);
    expect(heartbeatAlive(root, 'ses-a', NOW + HEARTBEAT_WINDOW_MS + 1, same)).toBe(false);
    expect(heartbeatVerdict(root, '', NOW)).toBe('gone');
    expect(heartbeatVerdict(root, 'ses-missing', NOW)).toBe('gone');
  });

  it('a reader never creates the host id', () => {
    const context = localLivenessContext(NOW, {}, home);
    expect(context.hostId).toBeNull();
    expect(existsSync(hostIdPath(home))).toBe(false);
    expect(context.bootId).toBe(currentBootId());
  });
});

describe('session start sweeps ended heartbeats (HB-5, AC-12)', () => {
  const same = { bootId: BOOT, hostId: HOST, pidAlive: (pid: number) => pid === AGENT };
  const beat = (age: number, pid = AGENT) => ({
    schema: HEARTBEAT_SCHEMA,
    session_id: 'x',
    written_at: new Date(NOW - age).toISOString(),
    pid,
    boot_id: BOOT,
    host_id: HOST,
  });

  const OLD_FILE = HEARTBEAT_WINDOW_MS * 10;

  it('AC-12: removes only the gone sessions .live files and skips a crafted session id', () => {
    liveFile('ses-live.live', beat(5_000), OLD_FILE);
    liveFile('ses-stale.live', beat(HEARTBEAT_WINDOW_MS + 1), OLD_FILE);
    liveFile('ses-dead.live', beat(5_000, AGENT + 1), OLD_FILE);
    liveFile('ses-broken.live', '{nope', OLD_FILE);
    liveFile('ses-own.live', beat(HEARTBEAT_WINDOW_MS * 10), OLD_FILE);
    liveFile('bad id!.live', beat(HEARTBEAT_WINDOW_MS * 10), OLD_FILE);
    liveFile('.hidden.live', beat(HEARTBEAT_WINDOW_MS * 10), OLD_FILE);
    liveFile('ses-stale.json', '{}', OLD_FILE);
    liveFile('ses-stale.live.tmp-1-1', '{}', OLD_FILE);
    const removed = sweepGoneHeartbeats(root, 'ses-own', NOW, same);
    expect(removed).toEqual(['ses-broken.live', 'ses-dead.live', 'ses-stale.live']);
    const dir = join(root, '.paqad/session/hud');
    for (const kept of [
      'ses-live.live',
      'ses-own.live',
      'bad id!.live',
      '.hidden.live',
      'ses-stale.json',
      'ses-stale.live.tmp-1-1',
    ]) {
      expect(existsSync(join(dir, kept))).toBe(true);
    }
  });

  it('AC-12: keeps the heartbeat of a session that started before its first beat and one written within the window', () => {
    const hookOnly = {
      schema: HEARTBEAT_SCHEMA,
      session_id: 'x',
      pid: AGENT,
      boot_id: BOOT,
      host_id: HOST,
    };
    liveFile('ses-new.live', hookOnly, 5_000);
    liveFile('ses-rewritten.live', beat(HEARTBEAT_WINDOW_MS * 10), HEARTBEAT_WINDOW_MS - 1_000);
    liveFile('ses-starting.live', hookOnly, OLD_FILE);
    liveFile('ses-never.live', { ...hookOnly, pid: AGENT + 1 }, OLD_FILE);
    liveFile('ses-elsewhere.live', { ...hookOnly, boot_id: 'boot-b' }, OLD_FILE);
    const removed = sweepGoneHeartbeats(root, 'ses-own', NOW, same);
    expect(removed).toEqual(['ses-elsewhere.live', 'ses-never.live']);
    const dir = join(root, '.paqad/session/hud');
    for (const kept of ['ses-new.live', 'ses-rewritten.live', 'ses-starting.live']) {
      expect(existsSync(join(dir, kept))).toBe(true);
    }
  });

  it('AC-12: never follows a symlink and does nothing with no folder', () => {
    expect(sweepGoneHeartbeats(root, 'ses-own', NOW, same)).toEqual([]);
    const outside = join(home, 'target.live');
    writeFileSync(outside, JSON.stringify(beat(HEARTBEAT_WINDOW_MS * 10)));
    mkdirSync(join(root, '.paqad/session/hud'), { recursive: true });
    try {
      symlinkSync(outside, join(root, '.paqad/session/hud/ses-link.live'));
    } catch {
      return;
    }
    expect(sweepGoneHeartbeats(root, null, NOW, same)).toEqual([]);
    expect(existsSync(outside)).toBe(true);
  });
});

describe('the heartbeat against its published schema (RS-4, AC-2)', () => {
  const ajv = new Ajv({ allErrors: true, allowUnionTypes: true });
  const validate = ajv.compile(
    JSON.parse(
      readFileSync(join(REPO, 'runtime/schemas/read-surface/heartbeat.schema.json'), 'utf8'),
    ) as object,
  );

  it('AC-2: the hook write and the plugin beat, as written, both pass', () => {
    recordHookHeartbeat(root, 'ses-a', { pid: AGENT, bootId: BOOT, hostId: HOST });
    expect(validate(readHeartbeat(root, 'ses-a'))).toBe(true);
    pluginBeat('ses-a', NOW);
    expect(validate(readHeartbeat(root, 'ses-a'))).toBe(true);
    pluginBeat('ses-b', NOW);
    expect(validate(readHeartbeat(root, 'ses-b'))).toBe(true);
  });

  it('AC-2: an unknown major, a string pid or a missing session id fails', () => {
    pluginBeat('ses-a', NOW);
    const good = readHeartbeat(root, 'ses-a')!;
    expect(validate({ ...good, schema: 'paqad.heartbeat/2' })).toBe(false);
    expect(validate({ ...good, pid: '12' })).toBe(false);
    const { session_id: _id, ...noSession } = good;
    expect(_id).toBe('ses-a');
    expect(validate(noSession)).toBe(false);
  });
});
