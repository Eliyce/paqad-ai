import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { PATHS } from '@/core/constants/paths.js';
import { removePaqadPath, takeHousekeepingLock } from '@/core/fs/paqad-remove.js';
import {
  HUD_HEARTBEAT_SUFFIX,
  hudHeartbeatPath,
  safeSessionId,
  writeFileAtomic,
} from '@/hud/files.js';

import {
  agentPid,
  currentBootId,
  ensureHostId,
  readHostId,
  type ProcessLookup,
} from './heartbeat-identity.js';
import {
  HEARTBEAT_SCHEMA,
  HEARTBEAT_WINDOW_MS,
  judgeHeartbeat,
  parseHeartbeat,
  pidIsRunning,
  type HeartbeatRecord,
  type HeartbeatVerdict,
  type LivenessContext,
} from './heartbeat-liveness.js';

export type { HeartbeatRecord, HeartbeatVerdict, LivenessContext };

const SWEEPABLE_NAME = /^[A-Za-z0-9_-][A-Za-z0-9._-]*\.live$/;

function validPid(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

export function readHeartbeatFile(path: string): HeartbeatRecord | null {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    return null;
  }
  return parseHeartbeat(text);
}

export function readHeartbeat(projectRoot: string, sessionId: string): HeartbeatRecord | null {
  return readHeartbeatFile(hudHeartbeatPath(projectRoot, sessionId));
}

export function localLivenessContext(
  now: number = Date.now(),
  overrides: Partial<Omit<LivenessContext, 'now'>> = {},
  home: string = homedir(),
): LivenessContext {
  return {
    now,
    bootId: 'bootId' in overrides ? (overrides.bootId ?? null) : currentBootId(),
    hostId: 'hostId' in overrides ? (overrides.hostId ?? null) : readHostId(home),
    pidAlive: overrides.pidAlive ?? pidIsRunning,
  };
}

export function heartbeatVerdict(
  projectRoot: string,
  sessionId: string,
  now: number = Date.now(),
  overrides: Partial<Omit<LivenessContext, 'now'>> = {},
): HeartbeatVerdict {
  if (typeof sessionId !== 'string' || sessionId.trim() === '') return 'gone';
  return judgeHeartbeat(
    readHeartbeat(projectRoot, sessionId),
    localLivenessContext(now, overrides),
  );
}

export function heartbeatAlive(
  projectRoot: string,
  sessionId: string,
  now: number = Date.now(),
  overrides: Partial<Omit<LivenessContext, 'now'>> = {},
): boolean {
  return heartbeatVerdict(projectRoot, sessionId, now, overrides) === 'alive';
}

export interface HookHeartbeatOptions {
  env?: NodeJS.ProcessEnv;
  home?: string;
  force?: boolean;
  pid?: number | null;
  bootId?: string | null;
  hostId?: string | null;
  ppid?: number;
  lookup?: ProcessLookup;
  pidAlive?: (pid: number) => boolean;
}

function identityIsCurrent(
  previous: HeartbeatRecord | null,
  bootId: string | null,
  hostId: string | null,
  pidAlive: (pid: number) => boolean,
): boolean {
  if (previous === null || !validPid(previous.pid)) return false;
  if (bootId === null || hostId === null) return false;
  if (previous.boot_id !== bootId || previous.host_id !== hostId) return false;
  try {
    return pidAlive(previous.pid);
  } catch {
    return false;
  }
}

export function recordHookHeartbeat(
  projectRoot: string,
  sessionId: string,
  options: HookHeartbeatOptions = {},
): HeartbeatRecord | null {
  if (typeof sessionId !== 'string' || sessionId.trim() === '') return null;
  const path = hudHeartbeatPath(projectRoot, sessionId);
  const previous = readHeartbeatFile(path);
  const bootId = 'bootId' in options ? (options.bootId ?? null) : currentBootId();
  const hostId = 'hostId' in options ? (options.hostId ?? null) : ensureHostId(options.home);
  const pidAlive = options.pidAlive ?? pidIsRunning;
  if (options.force !== true && identityIsCurrent(previous, bootId, hostId, pidAlive)) return null;
  const pid =
    'pid' in options
      ? (options.pid ?? null)
      : agentPid(options.env ?? process.env, { ppid: options.ppid, lookup: options.lookup });
  const kept: HeartbeatRecord = { ...previous };
  delete kept.pid;
  delete kept.boot_id;
  delete kept.host_id;
  const next: HeartbeatRecord = {
    ...kept,
    schema: HEARTBEAT_SCHEMA,
    session_id: sessionId,
    ...(validPid(pid) ? { pid } : {}),
    ...(bootId !== null ? { boot_id: bootId } : {}),
    ...(hostId !== null ? { host_id: hostId } : {}),
  };
  writeFileAtomic(path, `${JSON.stringify(next)}\n`);
  return next;
}

function writtenWithinWindow(path: string, now: number): boolean {
  let mtimeMs: number;
  try {
    mtimeMs = lstatSync(path).mtimeMs;
  } catch {
    return true;
  }
  return now - mtimeMs < HEARTBEAT_WINDOW_MS;
}

function awaitingFirstBeat(record: HeartbeatRecord | null, context: LivenessContext): boolean {
  if (record === null || typeof record.written_at === 'string' || !validPid(record.pid)) {
    return false;
  }
  if (typeof record.boot_id !== 'string' || typeof record.host_id !== 'string') return false;
  if (record.boot_id !== context.bootId || record.host_id !== context.hostId) return false;
  try {
    return context.pidAlive(record.pid);
  } catch {
    return true;
  }
}

export function sweepGoneHeartbeats(
  projectRoot: string,
  currentSessionId: string | null | undefined,
  now: number = Date.now(),
  overrides: Partial<Omit<LivenessContext, 'now'>> = {},
): string[] {
  const dir = join(projectRoot, PATHS.HUD_DIR);
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const own =
    typeof currentSessionId === 'string' && currentSessionId.trim() !== ''
      ? `${safeSessionId(currentSessionId)}${HUD_HEARTBEAT_SUFFIX}`
      : null;
  const lock = takeHousekeepingLock(projectRoot);
  if (lock === null) return [];
  const context = localLivenessContext(now, overrides);
  const removed: string[] = [];
  try {
    for (const entry of entries) {
      if (!entry.isFile() || !SWEEPABLE_NAME.test(entry.name) || entry.name === own) continue;
      const path = join(dir, entry.name);
      if (writtenWithinWindow(path, context.now)) continue;
      const record = readHeartbeatFile(path);
      if (awaitingFirstBeat(record, context)) continue;
      if (judgeHeartbeat(record, context) !== 'gone') continue;
      if (removePaqadPath(projectRoot, `${PATHS.HUD_DIR}/${entry.name}`).removed) {
        removed.push(entry.name);
      }
    }
  } finally {
    lock.release();
  }
  return removed.sort();
}
