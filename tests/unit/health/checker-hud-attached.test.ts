import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { HealthChecker } from '@/health/checker.js';
import * as ts from '@/health/hud-attachment.js';
import { readHudAttachment } from '@/health/hud-attachment.js';
import * as rule from '@/health/heartbeat-liveness.js';
import * as mjs from '../../../runtime/hooks/lib/hud-heartbeat.mjs';
import { CLOUD_HUD_LINE as MOD_CLOUD_LINE } from '../../../runtime/claude-plugin/mod/commands.ts';

const NOW = Date.parse('2026-11-16T12:00:00.000Z');
let root: string;

function touch(name: string, at: number, body = '{}'): void {
  const dir = join(root, '.paqad/session/hud');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), body);
  utimesSync(join(dir, name), new Date(at), new Date(at));
}

function beatBody(at: number, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({
    schema: rule.HEARTBEAT_SCHEMA,
    session_id: 'ses-a',
    written_at: new Date(at).toISOString(),
    ...extra,
  });
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'paqad-hud-doctor-'));
  vi.stubEnv('CLAUDE_CODE_REMOTE', '');
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

async function hudCheck() {
  const report = await new HealthChecker({ managedSettingsPaths: [], now: () => NOW }).run(root);
  return report.checks.find((check) => check.name === 'Claude Code HUD');
}

describe('the doctor reports a missing HUD (W5)', () => {
  it('AC-29: warns with the session note and the one fix when the latest session has a fresh snapshot and no heartbeat', async () => {
    touch('ses-a.json', NOW - 60_000);
    const check = await hudCheck();
    expect(check).toMatchObject({
      status: 'warning',
      detail: mjs.HUD_NOT_ATTACHED_NOTE,
      remediation: mjs.HUD_NOT_ATTACHED_FIX,
    });
  });

  it('AC-29: warns on an unattached record the prompt gate wrote, in its words', async () => {
    touch('ses-a.json', NOW - 3 * 60 * 60_000);
    touch(
      'ses-a.unattached',
      NOW - 3 * 60 * 60_000,
      JSON.stringify({ note: mjs.HUD_NOT_ATTACHED_NOTE, fix: mjs.HUD_NOT_ATTACHED_FIX }),
    );
    expect((await hudCheck())?.status).toBe('warning');
  });

  it('AC-29: passes when the HUD beat for the latest session, and with no session in the last day', async () => {
    touch('ses-a.json', NOW - 60_000);
    touch('ses-a.live', NOW - 30_000, beatBody(NOW - 30_000));
    expect((await hudCheck())?.status).toBe('pass');
    rmSync(join(root, '.paqad'), { recursive: true, force: true });
    touch('ses-old.json', NOW - 2 * 24 * 60 * 60_000);
    expect(readHudAttachment(root, {}, NOW)).toEqual({ state: 'no-session' });
  });

  it('AC-8: in a cloud session the doctor prints the cloud line as information', async () => {
    vi.stubEnv('CLAUDE_CODE_REMOTE', 'true');
    expect(await hudCheck()).toMatchObject({ status: 'info', detail: mjs.CLOUD_HUD_LINE });
  });

  it('AC-8, AC-29: the prompt gate, the doctor and the mod share one wording and one set of windows', () => {
    expect(ts.CLOUD_HUD_LINE).toBe(mjs.CLOUD_HUD_LINE);
    expect(MOD_CLOUD_LINE).toBe(mjs.CLOUD_HUD_LINE);
    expect(ts.HUD_NOT_ATTACHED_NOTE).toBe(mjs.HUD_NOT_ATTACHED_NOTE);
    expect(ts.HUD_NOT_ATTACHED_FIX).toBe(mjs.HUD_NOT_ATTACHED_FIX);
    expect(rule.HEARTBEAT_WINDOW_MS).toBe(120_000);
    expect(ts).not.toHaveProperty('HEARTBEAT_WINDOW_MS');
    expect(mjs).not.toHaveProperty('HEARTBEAT_WINDOW_MS');
    expect(ts.SNAPSHOT_FRESH_MS).toBe(mjs.SNAPSHOT_FRESH_MS);
  });
});

describe('the doctor judges the heartbeat by the one rule (HB-2, HB-4, SC-1)', () => {
  const MACHINE = { bootId: 'boot-a', hostId: 'a'.repeat(32) };
  const SAME = { pid: 4242, boot_id: 'boot-a', host_id: 'a'.repeat(32) };

  it('HB-4: a fresh heartbeat whose agent ended on this machine reads unattached, not attached', () => {
    touch('ses-a.json', NOW - 60_000);
    touch('ses-a.live', NOW - 10_000, beatBody(NOW - 10_000, SAME));
    expect(readHudAttachment(root, {}, NOW, { ...MACHINE, pidAlive: () => true })).toEqual({
      state: 'attached',
      sessionId: 'ses-a',
    });
    expect(readHudAttachment(root, {}, NOW, { ...MACHINE, pidAlive: () => false })).toEqual({
      state: 'unattached',
      sessionId: 'ses-a',
    });
  });

  it('HB-4: the age of written_at counts, not the file time, and another boot uses age only', () => {
    touch('ses-a.json', NOW - 60_000);
    touch('ses-a.live', NOW - 1_000, beatBody(NOW - 10 * 60_000, SAME));
    expect(readHudAttachment(root, {}, NOW, MACHINE).state).toBe('unattached');
    touch('ses-a.live', NOW - 1_000, beatBody(NOW - 10_000, SAME));
    const otherBoot = { ...MACHINE, bootId: 'boot-b', pidAlive: () => false };
    expect(readHudAttachment(root, {}, NOW, otherBoot).state).toBe('attached');
  });

  it('HB-4: a hook-written heartbeat with no written_at yet does not count as attached', () => {
    touch('ses-a.json', NOW - 60_000);
    touch('ses-a.live', NOW - 1_000, JSON.stringify({ schema: rule.HEARTBEAT_SCHEMA, ...SAME }));
    expect(readHudAttachment(root, {}, NOW, { ...MACHINE, pidAlive: () => true }).state).toBe(
      'unattached',
    );
  });
});
