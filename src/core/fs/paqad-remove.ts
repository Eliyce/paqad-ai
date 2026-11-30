import { lstatSync, readdirSync, realpathSync, rmSync, unlinkSync, type Stats } from 'node:fs';

import { isAbsolute, join, normalize } from 'pathe';

import { PATHS } from '@/core/constants/paths.js';

import { acquireOwnedFileLock, type OwnedFileLock } from './file-lock.js';

export const SAFE_SESSION_FILE_ID = /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}$/;

export const HOUSEKEEPING_LOCK_STALE_MS = 60_000;

export type PaqadPathRefusal = 'outside' | 'symlink' | 'special' | 'unreadable';

export type PaqadPathCheck =
  | { ok: true; abs: string; bytes: number; mtimeMs: number; kind: 'file' | 'directory' }
  | { ok: false; reason: PaqadPathRefusal | 'missing' };

export type PaqadRemoval =
  { removed: true; bytes: number } | { removed: false; reason: PaqadPathRefusal | 'missing' };

function segmentsOf(relPath: string): string[] | null {
  if (relPath.includes('\0')) return null;
  const normalized = relPath.replaceAll('\\', '/');
  if (isAbsolute(normalized)) return null;
  const parts = normalized.split('/');
  if (parts.length < 2 || parts[0] !== PATHS.AGENCY_DIR) return null;
  if (parts.some((part) => part === '' || part === '.' || part === '..')) return null;
  return parts;
}

function measureTree(dir: string): number | null {
  let total = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      const inner = measureTree(path);
      if (inner === null) return null;
      total += inner;
    } else if (entry.isFile()) {
      total += lstatSync(path).size;
    } else {
      return null;
    }
  }
  return total;
}

function missingError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code;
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
  let stat: Stats | undefined;
  for (const part of parts) {
    current = join(current, part);
    try {
      stat = lstatSync(current);
    } catch (error) {
      return { ok: false, reason: missingError(error) ? 'missing' : 'unreadable' };
    }
    if (stat.isSymbolicLink()) return { ok: false, reason: 'symlink' };
  }
  const found = stat!;
  const mtimeMs = found.mtimeMs;
  if (found.isFile()) return { ok: true, abs: current, bytes: found.size, mtimeMs, kind: 'file' };
  if (!found.isDirectory()) return { ok: false, reason: 'special' };
  let bytes: number | null;
  try {
    bytes = measureTree(current);
  } catch {
    return { ok: false, reason: 'unreadable' };
  }
  if (bytes === null) return { ok: false, reason: 'symlink' };
  return { ok: true, abs: current, bytes, mtimeMs, kind: 'directory' };
}

export function removePaqadPath(projectRoot: string, relPath: string): PaqadRemoval {
  const check = checkPaqadPath(projectRoot, relPath);
  if (!check.ok) return { removed: false, reason: check.reason };
  try {
    if (check.kind === 'file') unlinkSync(check.abs);
    else rmSync(check.abs, { recursive: true });
  } catch {
    return { removed: false, reason: 'unreadable' };
  }
  return { removed: true, bytes: check.bytes };
}

export function takeHousekeepingLock(projectRoot: string): OwnedFileLock | null {
  try {
    return acquireOwnedFileLock(join(projectRoot, PATHS.HOUSEKEEPING_LOCK), {
      timeoutMs: 0,
      staleMs: HOUSEKEEPING_LOCK_STALE_MS,
    });
  } catch {
    return null;
  }
}
