import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { appendHookLog, logHookFailure } from './hook-log.mjs';
import { isProjectOnboarded } from './paqad-disabled.mjs';
import { pluginId } from './bundle-config.mjs';
import { hookDisplayName } from './display-name.mjs';

const DISPLAY_NAME = hookDisplayName();

function projectRootGuess() {
  return process.env.CLAUDE_PROJECT_DIR || process.env.PAQAD_PROJECT_ROOT || process.cwd();
}

export const SNAPSHOT_FRESH_MS = 15 * 60_000;

export const CLOUD_HUD_LINE = `The ${DISPLAY_NAME} HUD cannot draw in a cloud session: Claude Code shows no plugin view there. ${DISPLAY_NAME}'s checks still run.`;

export const HUD_NOT_ATTACHED_NOTE = `HUD not attached: this Claude Code session has a fresh ${DISPLAY_NAME} snapshot, but the ${DISPLAY_NAME} HUD has not drawn it.`;

// The hooks.log copy keeps the word paqad whatever the display name (NAME-3).
const HUD_NOT_ATTACHED_LOG =
  'HUD not attached: this Claude Code session has a fresh paqad snapshot, but the paqad HUD has not drawn it.';

export const HUD_NOT_ATTACHED_FIX = `Install or turn on the ${DISPLAY_NAME} plugin (\`claude plugin install ${pluginId(projectRootGuess())} --scope user\`), then type /reload-plugins.`;

export const PLUGIN_RELOAD_LINE = `${DISPLAY_NAME} installed its Claude Code plugin: type /reload-plugins to see the HUD now, or it shows next session.`;

export const QUIET_NARRATION_LINE = `[${DISPLAY_NAME}] The ${DISPLAY_NAME} HUD is live in this session and shows each stage as it runs, so skip the per-stage ▸ ${DISPLAY_NAME} lines. Keep the route line and the receipt.`;

const HUD_DIR = join('.paqad', 'session', 'hud');

function safeSessionId(sessionId) {
  return sessionId.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '_') || 'unknown';
}

export function heartbeatPath(projectRoot, sessionId) {
  return join(projectRoot, HUD_DIR, `${safeSessionId(sessionId)}.live`);
}

export function heartbeatIsLive(projectRoot, sessionId, liveness, now = Date.now()) {
  if (typeof sessionId !== 'string' || sessionId.trim() === '') return false;
  if (!liveness || typeof liveness.heartbeatAlive !== 'function') return false;
  return liveness.heartbeatAlive(projectRoot, sessionId, now) === true;
}

export function pluginHasBeaten(projectRoot, sessionId) {
  let raw;
  try {
    raw = readFileSync(heartbeatPath(projectRoot, sessionId), 'utf8');
  } catch {
    return false;
  }
  try {
    return typeof JSON.parse(raw)?.written_at === 'string';
  } catch {
    return false;
  }
}

export function recordAgentHeartbeat(projectRoot, sessionId, liveness, adapter) {
  if (adapter !== undefined && adapter !== 'claude-code') return false;
  if (typeof sessionId !== 'string' || sessionId.trim() === '') return false;
  if (!liveness || typeof liveness.recordHookHeartbeat !== 'function') return false;
  if (!isProjectOnboarded(projectRoot)) return false;
  try {
    return liveness.recordHookHeartbeat(projectRoot, sessionId) !== null;
  } catch (error) {
    logHookFailure(projectRoot, 'agent-entry-prompt-gate', error, 'writing the agent heartbeat');
    return false;
  }
}

function hudSnapshotPath(projectRoot, sessionId) {
  return join(projectRoot, HUD_DIR, `${safeSessionId(sessionId)}.json`);
}

export function snapshotQualified(projectRoot, sessionId) {
  let raw;
  try {
    raw = readFileSync(hudSnapshotPath(projectRoot, sessionId), 'utf8');
  } catch (error) {
    if (error?.code !== 'ENOENT' && error?.code !== 'ENOTDIR') throw error;
    return false;
  }
  return JSON.parse(raw)?.scope?.qualified === true;
}

export function quietNarration(projectRoot, sessionId, adapter, now = Date.now(), liveness = null) {
  if (adapter !== undefined && adapter !== 'claude-code') return '';
  try {
    const shown =
      heartbeatIsLive(projectRoot, sessionId, liveness, now) &&
      snapshotQualified(projectRoot, sessionId);
    return shown ? `${QUIET_NARRATION_LINE}\n` : '';
  } catch (error) {
    logHookFailure(
      projectRoot,
      'agent-entry-prompt-gate',
      error,
      'reading the HUD heartbeat and snapshot',
    );
    return '';
  }
}

export function snapshotPath(projectRoot, sessionId) {
  return hudSnapshotPath(projectRoot, sessionId);
}

export function unattachedPath(projectRoot, sessionId) {
  return join(projectRoot, HUD_DIR, `${safeSessionId(sessionId)}.unattached`);
}

function notedPath(projectRoot, sessionId, what) {
  return join(projectRoot, HUD_DIR, `${safeSessionId(sessionId)}.${what}-noted`);
}

export function isCloudSession(env = process.env) {
  return (
    String(env.CLAUDE_CODE_REMOTE ?? '')
      .trim()
      .toLowerCase() === 'true'
  );
}

function isHeadless(env) {
  return (
    (typeof env.CI === 'string' && env.CI !== '') ||
    (typeof env.PAQAD_HEADLESS === 'string' && env.PAQAD_HEADLESS !== '') ||
    env.CLAUDE_CODE_ENTRYPOINT === 'sdk-cli'
  );
}

function mtimeOf(path) {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return null;
  }
}

export function snapshotIsFresh(projectRoot, sessionId, now = Date.now()) {
  if (typeof sessionId !== 'string' || sessionId.trim() === '') return false;
  const modified = mtimeOf(hudSnapshotPath(projectRoot, sessionId));
  if (modified === null) return false;
  const age = now - modified;
  return age >= 0 && age <= SNAPSHOT_FRESH_MS;
}

function createOnce(projectRoot, path, data) {
  mkdirSync(join(projectRoot, HUD_DIR), { recursive: true });
  try {
    writeFileSync(path, data, { encoding: 'utf8', flag: 'wx' });
  } catch (error) {
    if (error?.code === 'EEXIST') return false;
    throw error;
  }
  return true;
}

function noteOnce(projectRoot, sessionId, what, now) {
  return createOnce(
    projectRoot,
    notedPath(projectRoot, sessionId, what),
    `${new Date(now).toISOString()}\n`,
  );
}

export function cloudHudLine(projectRoot, sessionId, env = process.env, now = Date.now()) {
  if (!isCloudSession(env) || typeof sessionId !== 'string' || sessionId.trim() === '') return '';
  try {
    return noteOnce(projectRoot, sessionId, 'cloud', now)
      ? `[${DISPLAY_NAME}] ${CLOUD_HUD_LINE}\n`
      : '';
  } catch (error) {
    logHookFailure(projectRoot, 'agent-entry-prompt-gate', error, 'noting the cloud HUD line');
    return '';
  }
}

export function recordHudAttachment(projectRoot, sessionId, options = {}) {
  const env = options.env ?? process.env;
  const now = options.now ?? Date.now();
  const adapter = options.adapter;
  const liveness = options.liveness ?? null;
  if (adapter !== undefined && adapter !== 'claude-code') return '';
  if (typeof sessionId !== 'string' || sessionId.trim() === '') return '';
  if (isCloudSession(env) || isHeadless(env) || !liveness) return '';
  try {
    const record = unattachedPath(projectRoot, sessionId);
    if (heartbeatIsLive(projectRoot, sessionId, liveness, now)) {
      rmSync(record, { force: true });
      return '';
    }
    if (!snapshotIsFresh(projectRoot, sessionId, now)) return '';
    const at = new Date(now).toISOString();
    const created = createOnce(
      projectRoot,
      record,
      `${JSON.stringify({ session_id: sessionId, at, note: HUD_NOT_ATTACHED_NOTE, fix: HUD_NOT_ATTACHED_FIX })}\n`,
    );
    if (!created) return '';
    appendHookLog(projectRoot, `hud: ${HUD_NOT_ATTACHED_LOG} (session ${sessionId})`);
    return `[${DISPLAY_NAME}] ${HUD_NOT_ATTACHED_NOTE} ${HUD_NOT_ATTACHED_FIX}\n`;
  } catch (error) {
    logHookFailure(projectRoot, 'agent-entry-prompt-gate', error, 'recording the HUD attachment');
    return '';
  }
}

export function pluginMigrateMarkPath(projectRoot, sessionId) {
  return join(projectRoot, '.paqad', 'session', 'plugin-migrate.d', safeSessionId(sessionId));
}

function migrationInstalledAt(home) {
  try {
    const record = JSON.parse(
      readFileSync(join(home, '.paqad-ai', 'plugin-migration.json'), 'utf8'),
    );
    if (record?.state !== 'installed' && record?.state !== 'done') return null;
    const at = Date.parse(String(record.installed_at ?? ''));
    return Number.isFinite(at) ? at : null;
  } catch {
    return null;
  }
}

export function pluginReloadLine(projectRoot, sessionId, options = {}) {
  const env = options.env ?? process.env;
  const now = options.now ?? Date.now();
  const home = options.home ?? homedir();
  if (typeof sessionId !== 'string' || sessionId.trim() === '' || isCloudSession(env)) return '';
  try {
    const started = mtimeOf(pluginMigrateMarkPath(projectRoot, sessionId));
    if (started === null || pluginHasBeaten(projectRoot, sessionId)) return '';
    const installedAt = migrationInstalledAt(home);
    if (installedAt === null || installedAt < started - 1000) return '';
    return noteOnce(projectRoot, sessionId, 'reload', now)
      ? `[${DISPLAY_NAME}] ${PLUGIN_RELOAD_LINE}\n`
      : '';
  } catch (error) {
    logHookFailure(projectRoot, 'agent-entry-prompt-gate', error, 'noting the plugin reload line');
    return '';
  }
}
