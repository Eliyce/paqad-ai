import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { PATHS } from '@/core/constants/paths.js';
import { checkPaqadPath, removePaqadPath, takeHousekeepingLock } from '@/core/fs/paqad-remove.js';

const POSIX = process.platform !== 'win32';
const CAN_DENY = POSIX && process.getuid?.() !== 0;
const roots: string[] = [];
const locked: string[] = [];

afterEach(() => {
  while (locked.length > 0) chmodSync(locked.pop()!, 0o755);
  while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true });
});

function project(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'paqad-remove-')));
  roots.push(root);
  mkdirSync(join(root, '.paqad'), { recursive: true });
  return root;
}

function write(root: string, rel: string, body = 'x'): string {
  const path = join(root, rel);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, body);
  return path;
}

function deny(path: string): void {
  chmodSync(path, 0o000);
  locked.push(path);
}

describe('only a real path inside .paqad/ may be removed (HK-3, AC-16)', () => {
  it('AC-16: refuses paths outside .paqad/, absolute paths, dot segments and NUL bytes', () => {
    const root = project();
    for (const rel of [
      '',
      '.paqad',
      'src/index.ts',
      '/etc/passwd',
      'C:/Windows/win.ini',
      '.paqad/../src',
      '.paqad/./x',
      '.paqad//x',
      '.paqad/x\0y',
    ]) {
      expect(checkPaqadPath(root, rel)).toEqual({ ok: false, reason: 'outside' });
      expect(removePaqadPath(root, rel)).toEqual({ removed: false, reason: 'outside' });
    }
  });

  it('AC-16: a missing project, a missing file and a path through a file are missing', () => {
    const root = project();
    write(root, '.paqad/session/file.json');
    expect(checkPaqadPath(join(root, 'gone'), '.paqad/x')).toEqual({
      ok: false,
      reason: 'missing',
    });
    expect(checkPaqadPath(root, '.paqad/session/none.json')).toEqual({
      ok: false,
      reason: 'missing',
    });
    expect(checkPaqadPath(root, '.paqad/session/file.json/inner')).toEqual({
      ok: false,
      reason: 'missing',
    });
    expect(removePaqadPath(root, '.paqad/session/none.json')).toEqual({
      removed: false,
      reason: 'missing',
    });
  });

  it('AC-16: measures and removes a file and a whole folder, with backslashes read as separators', () => {
    const root = project();
    write(root, '.paqad/session/a.json', 'abc');
    write(root, '.paqad/ledger/one/x.json', '12345');
    write(root, '.paqad/ledger/one/deep/y.json', '67');
    expect(checkPaqadPath(root, '.paqad\\session\\a.json')).toMatchObject({
      ok: true,
      kind: 'file',
      bytes: 3,
    });
    expect(checkPaqadPath(root, '.paqad/ledger/one')).toMatchObject({
      ok: true,
      kind: 'directory',
      bytes: 7,
    });
    expect(removePaqadPath(root, '.paqad/session/a.json')).toEqual({ removed: true, bytes: 3 });
    expect(removePaqadPath(root, '.paqad/ledger/one')).toEqual({ removed: true, bytes: 7 });
    expect(existsSync(join(root, '.paqad/ledger/one'))).toBe(false);
  });

  it.skipIf(!POSIX)('AC-16: refuses a symlink on the way, at the end and inside a folder', () => {
    const root = project();
    const outside = realpathSync(mkdtempSync(join(tmpdir(), 'paqad-remove-outside-')));
    roots.push(outside);
    write(outside, 'keep.txt');
    mkdirSync(join(root, '.paqad/ledger/deep/inner'), { recursive: true });
    symlinkSync(outside, join(root, '.paqad/linked'));
    symlinkSync(join(outside, 'keep.txt'), join(root, '.paqad/file-link'));
    symlinkSync(outside, join(root, '.paqad/ledger/deep/inner/link'));
    expect(checkPaqadPath(root, '.paqad/linked/keep.txt')).toEqual({
      ok: false,
      reason: 'symlink',
    });
    expect(checkPaqadPath(root, '.paqad/file-link')).toEqual({ ok: false, reason: 'symlink' });
    expect(removePaqadPath(root, '.paqad/ledger')).toEqual({ removed: false, reason: 'symlink' });
    expect(existsSync(join(outside, 'keep.txt'))).toBe(true);
  });

  it.skipIf(!POSIX)('AC-16: refuses a special file, alone or inside a folder', () => {
    const root = project();
    mkdirSync(join(root, '.paqad/ledger/with-fifo'), { recursive: true });
    execFileSync('mkfifo', [join(root, '.paqad/pipe')]);
    execFileSync('mkfifo', [join(root, '.paqad/ledger/with-fifo/pipe')]);
    expect(checkPaqadPath(root, '.paqad/pipe')).toEqual({ ok: false, reason: 'special' });
    expect(checkPaqadPath(root, '.paqad/ledger/with-fifo')).toEqual({
      ok: false,
      reason: 'symlink',
    });
  });

  it.skipIf(!CAN_DENY)('AC-16: a path it cannot read or delete is unreadable and stays', () => {
    const root = project();
    write(root, '.paqad/closed/a.json');
    write(root, '.paqad/sealed/inner/b.json');
    write(root, '.paqad/fixed/c.json');
    deny(join(root, '.paqad/closed'));
    deny(join(root, '.paqad/sealed/inner'));
    chmodSync(join(root, '.paqad/fixed'), 0o500);
    locked.push(join(root, '.paqad/fixed'));
    expect(checkPaqadPath(root, '.paqad/closed/a.json')).toEqual({
      ok: false,
      reason: 'unreadable',
    });
    expect(checkPaqadPath(root, '.paqad/sealed')).toEqual({ ok: false, reason: 'unreadable' });
    expect(removePaqadPath(root, '.paqad/fixed/c.json')).toEqual({
      removed: false,
      reason: 'unreadable',
    });
    chmodSync(join(root, '.paqad/fixed'), 0o755);
    expect(existsSync(join(root, '.paqad/fixed/c.json'))).toBe(true);
  });
});

describe('the housekeeping lock (HK-1, AC-15)', () => {
  it('AC-15: a second taker gets nothing until the first lets go', () => {
    const root = project();
    const first = takeHousekeepingLock(root);
    expect(first).not.toBeNull();
    expect(takeHousekeepingLock(root)).toBeNull();
    first!.release();
    const again = takeHousekeepingLock(root);
    expect(again).not.toBeNull();
    again!.release();
  });

  it('AC-15: a lock that cannot be made at all reads as busy, so the run removes nothing', () => {
    const root = project();
    write(root, PATHS.HOUSEKEEPING_LOCK.split('/').slice(0, 2).join('/'));
    expect(takeHousekeepingLock(root)).toBeNull();
  });
});
