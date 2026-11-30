import { randomBytes } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, uptime } from 'node:os';
import { join } from 'node:path';

import { execaSync } from 'execa';

export const HOST_ID_RELATIVE = join('.paqad-ai', 'host-id');
export const SHELL_NAMES = ['sh', 'bash', 'zsh', 'dash', 'fish', 'cmd', 'powershell', 'pwsh'];

const HOST_ID_PATTERN = /^[0-9a-f]{32,128}$/;
const MAX_HOPS = 8;
const LOOKUP_TIMEOUT_MS = 3_000;
const BOOT_ROUND_MS = 60_000;

export interface ProcessInfo {
  ppid: number;
  name: string;
}

export type ProcessLookup = (pid: number) => ProcessInfo | null;

export interface BootIdSources {
  platform?: NodeJS.Platform;
  readFile?: (path: string) => string;
  run?: (file: string, args: string[]) => string | null;
  now?: () => number;
  uptimeSeconds?: () => number;
}

function validPid(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

function runQuiet(file: string, args: string[]): string | null {
  try {
    const result = execaSync(file, args, {
      reject: false,
      timeout: LOOKUP_TIMEOUT_MS,
      windowsHide: true,
      stdin: 'ignore',
    });
    return result.exitCode === 0 && typeof result.stdout === 'string' ? result.stdout : null;
  } catch {
    return null;
  }
}

function trimmed(text: string | null | undefined): string | null {
  const value = typeof text === 'string' ? text.trim() : '';
  return value === '' ? null : value;
}

export function readBootId(sources: BootIdSources = {}): string | null {
  const platform = sources.platform ?? process.platform;
  const run = sources.run ?? runQuiet;
  try {
    if (platform === 'linux') {
      const read = sources.readFile ?? ((path: string) => readFileSync(path, 'utf8'));
      return trimmed(read('/proc/sys/kernel/random/boot_id'));
    }
    if (platform === 'darwin') return trimmed(run('sysctl', ['-n', 'kern.bootsessionuuid']));
    if (platform === 'win32') {
      const now = (sources.now ?? Date.now)();
      const up = (sources.uptimeSeconds ?? uptime)();
      if (!Number.isFinite(up) || up < 0) return null;
      const boot = Math.round((now - up * 1000) / BOOT_ROUND_MS) * BOOT_ROUND_MS;
      return `boot-${new Date(boot).toISOString()}`;
    }
  } catch {}
  return null;
}

let cachedBootId: string | null | undefined;

export function currentBootId(): string | null {
  if (cachedBootId === undefined) cachedBootId = readBootId();
  return cachedBootId;
}

export function hostIdPath(home: string = homedir()): string {
  return join(home, HOST_ID_RELATIVE);
}

export function readHostId(home: string = homedir()): string | null {
  try {
    const text = readFileSync(hostIdPath(home), 'utf8').trim();
    return HOST_ID_PATTERN.test(text) ? text : null;
  } catch {
    return null;
  }
}

export function ensureHostId(home: string = homedir()): string | null {
  const known = readHostId(home);
  if (known !== null) return known;
  const path = hostIdPath(home);
  const id = randomBytes(16).toString('hex');
  try {
    mkdirSync(join(home, '.paqad-ai'), { recursive: true });
    try {
      writeFileSync(path, `${id}\n`, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
      return id;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    const raced = readHostId(home);
    if (raced !== null) return raced;
    writeFileSync(path, `${id}\n`, { encoding: 'utf8', mode: 0o600 });
    chmodSync(path, 0o600);
    return id;
  } catch {
    return null;
  }
}

function baseName(name: string): string {
  const last = name.split(/[\\/]/).pop() ?? '';
  return last
    .trim()
    .toLowerCase()
    .replace(/^-+/, '')
    .replace(/\.exe$/, '');
}

export function isShellName(name: string): boolean {
  return SHELL_NAMES.includes(baseName(name));
}

function parseProcessLine(text: string | null): ProcessInfo | null {
  const match = /^\s*(\d+)\s+(.+?)\s*$/.exec((text ?? '').split(/\r?\n/).find(Boolean) ?? '');
  if (!match) return null;
  const ppid = Number(match[1]);
  return validPid(ppid) || ppid === 0 ? { ppid, name: match[2]! } : null;
}

export function systemProcessLookup(
  platform: NodeJS.Platform = process.platform,
  run: (file: string, args: string[]) => string | null = runQuiet,
): ProcessLookup {
  return (pid) => {
    if (!validPid(pid)) return null;
    if (platform === 'win32') {
      return parseProcessLine(
        run('powershell', [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          `$p = Get-CimInstance Win32_Process -Filter "ProcessId=${pid}"; if ($p) { "$($p.ParentProcessId) $($p.Name)" }`,
        ]),
      );
    }
    return parseProcessLine(run('ps', ['-o', 'ppid=', '-o', 'comm=', '-p', String(pid)]));
  };
}

export interface AgentPidSources {
  ppid?: number;
  lookup?: ProcessLookup;
}

export function agentPid(
  env: NodeJS.ProcessEnv = process.env,
  sources: AgentPidSources = {},
): number | null {
  const claimed = Number(String(env.CLAUDE_PID ?? '').trim());
  if (String(env.CLAUDE_PID ?? '').trim() !== '' && validPid(claimed)) return claimed;
  const lookup = sources.lookup ?? systemProcessLookup();
  let pid = sources.ppid ?? process.ppid;
  if (!validPid(pid)) return null;
  for (let hop = 0; hop < MAX_HOPS; hop += 1) {
    const info = lookup(pid);
    if (info === null || !isShellName(info.name)) return pid;
    if (!validPid(info.ppid) || info.ppid === 1 || info.ppid === pid) return pid;
    pid = info.ppid;
  }
  return pid;
}
