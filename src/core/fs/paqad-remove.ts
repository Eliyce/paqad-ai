import { lstatSync, readdirSync, realpathSync, rmSync, unlinkSync } from 'node:fs';

import { isAbsolute, join, normalize } from 'pathe';

import { PATHS } from '@/core/constants/paths.js';

import { acquireOwnedFileLock, FileLockTimeoutError, type OwnedFileLock } from './file-lock.js';

export const SAFE_SESSION_FILE_ID = /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}$/;

export const HOUSEKEEPING_LOCK_STALE_MS = 60_000;

export type PaqadPathRefusal = 'outside' | 'symlink' | 'special' | 'unreadable';

export type PaqadPathCheck =
  | { ok: true; abs: string; bytes: number; mtimeMs: number; kind: 'file' | 'directory' }
  | { ok: false; reason: PaqadPathRefusal | 'missing' };

export type PaqadRemoval =
  { removed: true; bytes: number } | { removed: false; reason: PaqadPathRefusal | 'missing' };

function segmentsOf(relPath: string): string[] | null {
  if (typeof relPath !== 'string' || relPath === '' || relPath.includes('\0')) return null;
  const normalized = relPath.replaceAll('\\', '/');
  if (isAbsolute(normalized)) return null;
  const parts = normalized.split('/');
  if (parts.length < 2 || parts[0] !== PATHS.AGENCY_DIR) return null;
  if (parts.some((part) => part === '' || part === '.' || part === '..')) return null;
  return parts;
}

function measureTree(dir: string): number | null {
  let total = 0;
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isSymbolicLink()) return null;
    if (entry.isDirectory()) {
      const inner = measureTree(path);
      if (inner === null) return null;
      total += inner;
      continue;
    }
    if (!entry.isFile()) return null;
    try {
      total += lstatSync(path).size;
    } catch {
      return null;
    }
  }
  return total;
}

function missingError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

export function checkPaqadPath(projectRoot: string, relPath: string): PaqadPathCheck {
  const parts = segmentsOf(relPath);
  if (parts === null) return { ok: false, reason: 'outside' };
  let current: string;
  try {
    current = normalize(realpathSync(projectRoot));
  } catch {
    return { ok: false, reason: 'missing' };
  }
  const paqadRoot = join(current, PATHS.AGENCY_DIR);
  for (let index = 0; index < parts.length; index += 1) {
    current = join(current, parts[index]!);
    let stat;
    try {
      stat = lstatSync(current);
    } catch (error) {
      return { ok: false, reason: missingError(error) ? 'missing' : 'unreadable' };
    }
    if (stat.isSymbolicLink()) return { ok: false, reason: 'symlink' };
    if (index < parts.length - 1) {
      if (!stat.isDirectory()) return { ok: false, reason: 'missing' };
      continue;
    }
    let real: string;
    try {
      real = normalize(realpathSync(current));
    } catch {
      return { ok: false, reason: 'unreadable' };
    }
    if (real !== current || !real.startsWith(`${paqadRoot}/`)) {
      return { ok: false, reason: 'outside' };
    }
    const mtimeMs = stat.mtimeMs;
    if (stat.isFile()) return { ok: true, abs: current, bytes: stat.size, mtimeMs, kind: 'file' };
    if (!stat.isDirectory()) return { ok: false, reason: 'special' };
    const bytes = measureTree(current);
    if (bytes === null) return { ok: false, reason: 'symlink' };
    return { ok: true, abs: current, bytes, mtimeMs, kind: 'directory' };
  }
  return { ok: false, reason: 'outside' };
}

export function removePaqadPath(projectRoot: string, relPath: string): PaqadRemoval {
  const check = checkPaqadPath(projectRoot, relPath);
  if (!check.ok) return { removed: false, reason: check.reason };
  try {
    if (check.kind === 'file') unlinkSync(check.abs);
    else rmSync(check.abs, { recursive: true });
  } catch (error) {
    return { removed: false, reason: missingError(error) ? 'missing' : 'unreadable' };
  }
  return { removed: true, bytes: check.bytes };
}

export function takeHousekeepingLock(projectRoot: string): OwnedFileLock | null {
  try {
    return acquireOwnedFileLock(join(projectRoot, PATHS.HOUSEKEEPING_LOCK), {
      timeoutMs: 0,
      staleMs: HOUSEKEEPING_LOCK_STALE_MS,
    });
  } catch (error) {
    if (error instanceof FileLockTimeoutError) return null;
    throw error;
  }
}
