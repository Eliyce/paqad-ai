import { processIsGone } from '@/core/fs/file-lock.js';

export const HEARTBEAT_SCHEMA = 'paqad.heartbeat/1';
export const HEARTBEAT_MS = 60_000;
export const HEARTBEAT_WINDOW_MS = 120_000;

export interface HeartbeatRecord {
  schema?: string;
  session_id?: string;
  written_at?: string;
  pid?: number;
  boot_id?: string;
  host_id?: string;
}

export type HeartbeatVerdict = 'alive' | 'gone';

export interface LivenessContext {
  now: number;
  bootId: string | null;
  hostId: string | null;
  pidAlive: (pid: number) => boolean;
}

export function pidIsRunning(pid: number): boolean {
  return !processIsGone(pid);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function filled(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

function validPid(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

export function parseHeartbeat(text: string | null): HeartbeatRecord | null {
  if (text === null) return null;
  try {
    const value: unknown = JSON.parse(text);
    return isRecord(value) ? (value as HeartbeatRecord) : null;
  } catch {
    return null;
  }
}

function sameMachineAndBoot(record: Record<string, unknown>, context: LivenessContext): boolean {
  return (
    filled(record.host_id) &&
    filled(record.boot_id) &&
    record.host_id === context.hostId &&
    record.boot_id === context.bootId
  );
}

function pidStillRuns(pid: number, context: LivenessContext): boolean {
  try {
    return context.pidAlive(pid);
  } catch {
    return true;
  }
}

export function judgeHeartbeat(record: unknown, context: LivenessContext): HeartbeatVerdict {
  if (!isRecord(record) || typeof record.written_at !== 'string') return 'gone';
  const at = Date.parse(record.written_at);
  if (!Number.isFinite(at)) return 'gone';
  const age = context.now - at;
  if (age < 0 || age > HEARTBEAT_WINDOW_MS) return 'gone';
  if (!sameMachineAndBoot(record, context) || !validPid(record.pid)) return 'alive';
  return pidStillRuns(record.pid, context) ? 'alive' : 'gone';
}

export const HEARTBEAT_JSON_SCHEMA = {
  type: 'object',
  required: ['schema', 'session_id'],
  properties: {
    schema: { type: 'string', const: HEARTBEAT_SCHEMA },
    session_id: { type: 'string', minLength: 1 },
    written_at: {
      type: 'string',
      pattern: '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(\\.\\d+)?Z$',
      description:
        'When the plugin last beat, ISO-8601 UTC. Absent until the first beat; a heartbeat with no written_at is not alive.',
    },
    pid: {
      type: 'integer',
      minimum: 1,
      description: "The coding agent's own process id on the machine and boot named below.",
    },
    boot_id: {
      type: 'string',
      minLength: 1,
      description:
        "The machine's current boot, so a process id reused after a restart is not taken for the old one.",
    },
    host_id: {
      type: 'string',
      minLength: 1,
      description:
        'A stable random id for the machine; it is not derived from any hardware or network name.',
    },
  },
} as const;
