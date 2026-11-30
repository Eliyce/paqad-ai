import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { heartbeatVerdict, readHeartbeat, recordHookHeartbeat } from '@/health/heartbeat-files.js';
import { currentBootId } from '@/health/heartbeat-identity.js';
import { readHudAttachment } from '@/health/hud-attachment.js';
import { hudHeartbeatPath, safeSessionId } from '@/hud/files.js';

import { heartbeatText } from '../../runtime/claude-plugin/mod/heartbeat.ts';

const NOW = Date.parse('2026-11-30T09:00:00.000Z');
const BOOT = 'boot-integration';
const HOST = 'd'.repeat(32);
const SESSION = 'ses-child';

let root: string;
let child: ChildProcess | null = null;

afterEach(() => {
  if (child && child.exitCode === null && child.signalCode === null) child.kill();
  child = null;
  rmSync(root, { recursive: true, force: true });
});

function startChild(): Promise<ChildProcess> {
  return new Promise((resolve, reject) => {
    const started = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1 << 30)'], {
      stdio: 'ignore',
      windowsHide: true,
    });
    started.once('error', reject);
    started.once('spawn', () => resolve(started));
  });
}

function exited(process: ChildProcess): Promise<void> {
  return new Promise((resolve) => {
    if (process.exitCode !== null || process.signalCode !== null) resolve();
    else process.once('exit', () => resolve());
  });
}

describe('a killed agent reads gone on the next same-machine check (HB-2, AC-8)', () => {
  it('AC-8: a started child with a fresh heartbeat reads alive, and gone after its exit event', async () => {
    root = mkdtempSync(join(tmpdir(), 'paqad-heartbeat-child-'));
    child = await startChild();
    const pid = child.pid!;
    expect(pid).toBeGreaterThan(0);
    recordHookHeartbeat(root, SESSION, { pid, bootId: BOOT, hostId: HOST });
    const path = hudHeartbeatPath(root, SESSION);
    writeFileSync(path, heartbeatText(JSON.stringify(readHeartbeat(root, SESSION)), SESSION, NOW));
    const machine = { bootId: BOOT, hostId: HOST };
    expect(heartbeatVerdict(root, SESSION, NOW, machine)).toBe('alive');
    const done = exited(child);
    child.kill();
    await done;
    expect(heartbeatVerdict(root, SESSION, NOW, machine)).toBe('gone');
    expect(heartbeatVerdict(root, SESSION, NOW, { bootId: 'another-boot', hostId: HOST })).toBe(
      'alive',
    );
  });

  it('AC-8: the doctor reading agrees, with the session gone once the child has exited', async () => {
    root = mkdtempSync(join(tmpdir(), 'paqad-heartbeat-doctor-'));
    child = await startChild();
    const pid = child.pid!;
    recordHookHeartbeat(root, SESSION, { pid, bootId: BOOT, hostId: HOST });
    const path = hudHeartbeatPath(root, SESSION);
    writeFileSync(join(root, '.paqad/session/hud', `${safeSessionId(SESSION)}.json`), '{}');
    const machine = { bootId: BOOT, hostId: HOST };
    const now = Date.now() + 1_000;
    writeFileSync(path, heartbeatText(JSON.stringify(readHeartbeat(root, SESSION)), SESSION, now));
    expect(readHudAttachment(root, {}, now, machine)).toEqual({
      state: 'attached',
      sessionId: SESSION,
    });
    const done = exited(child);
    child.kill();
    await done;
    expect(readHudAttachment(root, {}, now, machine)).toEqual({
      state: 'unattached',
      sessionId: SESSION,
    });
  });

  it('reads a boot id for this machine on Linux, macOS and Windows', () => {
    if (!['linux', 'darwin', 'win32'].includes(process.platform)) return;
    expect(currentBootId()).toMatch(/\S/);
  });
});
