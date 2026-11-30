import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { createPruneCommand, formatBytes, renderPruneText } from '@/cli/commands/prune.js';
import { takeHousekeepingLock } from '@/core/fs/paqad-remove.js';
import { seedFeatureRecord } from '@/feature-evidence/feature-record.js';
import type { PruneResult } from '@/feature-evidence/housekeeping.js';

const DAY = 24 * 60 * 60 * 1000;
const CHANGE = 'tidy-01M8NKSK000000000000000001';

const roots: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true });
});

function project(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'paqad-prune-cli-')));
  roots.push(root);
  mkdirSync(join(root, '.paqad'), { recursive: true });
  return root;
}

function write(root: string, rel: string, body: string, ageMs = 0): string {
  const path = join(root, rel);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, body);
  const seconds = (Date.now() - ageMs) / 1000;
  utimesSync(path, seconds, seconds);
  return path;
}

async function prune(args: string[]): Promise<string> {
  let out = '';
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
    out += String(chunk);
    return true;
  });
  await createPruneCommand().parseAsync(args, { from: 'user' });
  vi.restoreAllMocks();
  return out;
}

describe('paqad-ai prune (HK-5)', () => {
  it('AC-13: --dry-run lists the files and bytes, then the real run removes that same list', async () => {
    const root = project();
    const old = write(root, '.paqad/session/hud/ses-old.json', '{"a":1}', 30 * DAY);
    write(root, '.paqad/session/hud/ses-new.json', '{}', DAY);

    const dry = JSON.parse(await prune(['--dry-run', '--json', '--project-root', root])) as {
      items: Array<{ path: string; bytes: number }>;
      dry_run: boolean;
    };
    expect(dry.dry_run).toBe(true);
    expect(dry.items).toEqual([
      { kind: 'session-file', path: '.paqad/session/hud/ses-old.json', bytes: 7 },
    ]);
    expect(existsSync(old)).toBe(true);

    const text = await prune(['--project-root', root]);
    expect(text).toContain('Removed 1 item, freeing 7 B.');
    expect(text).toContain('session file  .paqad/session/hud/ses-old.json  7 B');
    expect(existsSync(old)).toBe(false);
    const log = readFileSync(join(root, '.paqad/logs/housekeeping.log'), 'utf8').trim().split('\n');
    expect(log).toHaveLength(2);
    expect(log[0]).toMatch(/ prune dry-run: done session_files=1 bundles=0 /u);
    expect(log[1]).toMatch(/ prune: done session_files=1 bundles=0 checkpoint_refs=0 bytes=7 /u);
  });

  it('AC-15: while a lane runs it removes nothing and says why', async () => {
    const root = project();
    seedFeatureRecord(root, CHANGE, { adapter: 'claude-code', sessionId: 'ses-lane' });
    write(
      root,
      '.paqad/ledger/feature-evidence/_session/ses-lane.json',
      JSON.stringify({
        schema_version: 1,
        doc_type: 'paqad.feature-session',
        session_id: 'ses-lane',
        active: CHANGE,
        paused: [],
        lane: 'full',
        updated_at: new Date().toISOString(),
      }),
    );
    write(
      root,
      '.paqad/session/hud/ses-lane.live',
      JSON.stringify({ session_id: 'ses-lane', written_at: new Date().toISOString() }),
    );
    const old = write(root, '.paqad/session/hud/ses-old.json', '{}', 30 * DAY);
    const text = await prune(['--project-root', root]);
    expect(text).toContain(`Removed nothing: a lane is running: change ${CHANGE} is running`);
    expect(text).toContain('Run paqad-ai prune again once the lane has stopped.');
    expect(existsSync(old)).toBe(true);
  });

  it('AC-15: a second prune at the same time contends on the lock and exits cleanly', async () => {
    const root = project();
    const old = write(root, '.paqad/session/hud/ses-old.json', '{}', 30 * DAY);
    const lock = takeHousekeepingLock(root);
    try {
      const text = await prune(['--project-root', root]);
      expect(text).toBe('Removed nothing: another prune or housekeeping run holds the lock.\n');
      expect(process.exitCode ?? 0).toBe(0);
    } finally {
      lock?.release();
    }
    expect(existsSync(old)).toBe(true);
  });

  it('runs quietly as the background housekeeping pass', async () => {
    const root = project();
    const old = write(root, '.paqad/session/hud/ses-old.json', '{}', 30 * DAY);
    expect(await prune(['--housekeeping', '--project-root', root])).toBe('');
    expect(existsSync(old)).toBe(false);
    const log = readFileSync(join(root, '.paqad/logs/housekeeping.log'), 'utf8');
    expect(log).toMatch(/ housekeeping: done session_files=1 /u);
  });

  it('renders a stopped run, refused paths and sizes in plain words', () => {
    const result: PruneResult = {
      origin: 'housekeeping',
      dry_run: false,
      status: 'stopped',
      reason: 'time budget used; the rest goes next time',
      items: [{ kind: 'bundle', path: '.paqad/ledger/feature-evidence/x', bytes: 3 * 1024 }],
      counts: { session_files: 0, bundles: 1, checkpoint_refs: 0 },
      bytes: 3 * 1024,
      refused: [{ path: '.paqad/session/hud/link.json', reason: 'symlink' }],
      remaining: 2,
    };
    expect(renderPruneText(result)).toBe(
      [
        'Removed 1 item, freeing 3.0 KB.',
        '  change bundle  .paqad/ledger/feature-evidence/x  3.0 KB',
        'Stopped early (time budget used; the rest goes next time); 2 items left for next time.',
        'Left alone 1 path it may not remove:',
        '  .paqad/session/hud/link.json  (symlink)',
        '',
      ].join('\n'),
    );
    expect(formatBytes(5 * 1024 * 1024)).toBe('5.0 MB');
  });
  it('HK-5: renders a run that removed nothing, in the dry run and the real run, with or without a reason', () => {
    const base: PruneResult = {
      origin: 'prune',
      dry_run: true,
      status: 'blocked',
      reason: 'a lane is running: change x',
      items: [],
      counts: { session_files: 0, bundles: 0, checkpoint_refs: 0 },
      bytes: 0,
      refused: [],
      remaining: 0,
    };
    expect(renderPruneText(base)).toBe(
      'Would remove nothing: a lane is running: change x.\nRun paqad-ai prune again once the lane has stopped.\n',
    );
    expect(renderPruneText({ ...base, dry_run: false, status: 'busy', reason: null })).toBe(
      'Removed nothing: busy.\n',
    );
    expect(renderPruneText({ ...base, dry_run: false, status: 'disabled', reason: 'off' })).toBe(
      'Removed nothing: off.\n',
    );
    expect(
      renderPruneText({ ...base, dry_run: false, status: 'stopped', reason: null, remaining: 1 }),
    ).toBe('Removed 0 items, freeing 0 B.\nStopped early (stopped); 1 item left for next time.\n');
    expect(renderPruneText({ ...base, status: 'done', reason: null })).toBe(
      'Would remove 0 items, freeing 0 B.\n',
    );
    expect(formatBytes(3 * 1024 * 1024 * 1024 * 1024)).toBe('3072.0 GB');
  });
});
