#!/usr/bin/env node

import {
  appendFileSync,
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { basename, delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  anyLiveNpmHookLines,
  appendHooksLog,
  claudeDir,
  claudeSettingsPath,
  hasLiveNpmHookLines,
  isPaqadDisabled,
  isProjectOnboarded,
  onboardingJourneyExists,
  paqadHookScriptPath,
  parseHookPayload,
  pluginRootStandsDown,
  pluginStandsDownPassive,
  projectClaudeSettingsPaths,
  resolveProjectRoot,
  sessionIdFrom,
  writePluginActiveMarker,
} from './lib/paqad-disabled.mjs';
import { isDirectEntry } from './lib/direct-entry.mjs';
import { maybeSpawnMigrationTick } from './lib/plugin-migration-tick.mjs';
import { hookDisplayName } from './lib/display-name.mjs';
import {
  bundleConfigWarning,
  bundleMode,
  displayName as bundleDisplayName,
  pluginId as bundlePluginId,
  runningCopyFromEnv,
} from './lib/bundle-config.mjs';
import {
  checksOffWarning,
  hintLine,
  keepManagedVersion,
  repointBundleLink,
} from './lib/bundle-session.mjs';

const DISPLAY_NAME = hookDisplayName();

function frameworkHome(env = process.env) {
  return env.PAQAD_FRAMEWORK_HOME || join(homedir(), '.paqad-ai', 'current');
}

function symlinkType() {
  return process.platform === 'win32' ? 'junction' : undefined;
}

function readPackageVersion(dir) {
  try {
    const parsed = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    return typeof parsed.version === 'string' ? parsed.version : null;
  } catch {
    return null;
  }
}

function compareVersions(a, b) {
  const pa = String(a)
    .split('.')
    .map((n) => Number.parseInt(n, 10) || 0);
  const pb = String(b)
    .split('.')
    .map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d > 0 ? 1 : -1;
  }
  return 0;
}

function lstatSafe(path) {
  try {
    return lstatSync(path);
  } catch {
    return undefined;
  }
}

function linkTarget(path) {
  try {
    return readlinkSync(path);
  } catch {
    return null;
  }
}

function isNpmRuntime(target) {
  return typeof target === 'string' && target.includes('node_modules');
}

function isPluginCacheRuntime(target) {
  return (
    typeof target === 'string' && (target.includes('/plugins/') || target.includes('\\plugins\\'))
  );
}

function stableRuntimeHome(env = process.env) {
  const data = env.CLAUDE_PLUGIN_DATA;
  return typeof data === 'string' && data.length > 0 ? join(data, 'runtime') : null;
}

const RUNTIME_COPY_PARTS = ['package.json', 'dist', 'runtime'];
const RENAME_RETRY_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);
const RENAME_MAX_ATTEMPTS = 5;

function renameWithRetrySync(from, to, remove) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      renameSync(from, to);
      return;
    } catch (error) {
      const retryable = process.platform === 'win32' && RENAME_RETRY_CODES.has(error?.code ?? '');
      if (attempt >= RENAME_MAX_ATTEMPTS || !retryable) {
        remove(from);
        throw error;
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10 * 2 ** (attempt - 1));
    }
  }
}

function runtimeCopyVersion(copyRoot) {
  const st = lstatSafe(copyRoot);
  if (!st || st.isSymbolicLink() || !st.isDirectory()) {
    return null;
  }
  try {
    return readFileSync(join(copyRoot, 'version'), 'utf8').trim();
  } catch {
    return null;
  }
}

function removeTree(path) {
  rmSync(path, { recursive: true, force: true });
}

function removeTreeQuietly(path) {
  try {
    removeTree(path);
  } catch {
    return;
  }
}

function replaceRuntimeCopy(staging, copyRoot) {
  const st = lstatSafe(copyRoot);
  let retired = null;
  if (st && st.isSymbolicLink()) {
    rmSync(copyRoot, { force: true, recursive: false });
  } else if (st) {
    retired = `${copyRoot}.old-${process.pid}`;
    removeTree(retired);
    renameWithRetrySync(copyRoot, retired, () => undefined);
  }
  renameWithRetrySync(staging, copyRoot, removeTreeQuietly);
  if (retired) {
    removeTreeQuietly(retired);
  }
}

function ensureStablePluginRuntime(pluginRuntime, env = process.env) {
  const copyRoot = stableRuntimeHome(env);
  if (!copyRoot) {
    return pluginRuntime;
  }
  const pluginRoot = dirname(pluginRuntime);
  const linked = join(copyRoot, 'runtime');
  const staging = `${copyRoot}.tmp-${process.pid}`;
  try {
    const version = readPackageVersion(pluginRoot);
    if (!version) {
      return pluginRuntime;
    }
    if (runtimeCopyVersion(copyRoot) === version && existsSync(linked)) {
      return linked;
    }
    removeTree(staging);
    mkdirSync(staging, { recursive: true });
    for (const part of RUNTIME_COPY_PARTS) {
      const from = join(pluginRoot, part);
      if (existsSync(from)) {
        cpSync(from, join(staging, part), { recursive: true });
      }
    }
    writeFileSync(join(staging, 'version'), `${version}\n`, 'utf8');
    replaceRuntimeCopy(staging, copyRoot);
    return linked;
  } catch {
    removeTreeQuietly(staging);
    return pluginRuntime;
  }
}

function liveLinkVersion(home) {
  const target = linkTarget(home);
  if (!target || !existsSync(target)) return null;
  return readPackageVersion(dirname(target)) ?? readPackageVersion(target);
}

function repointFrameworkLink(pluginRuntime, env = process.env, options = {}) {
  const home = frameworkHome(env);
  const stat = lstatSafe(home);

  if (stat && stat.isDirectory() && !stat.isSymbolicLink()) {
    return;
  }

  if (options.keepLiveSameVersion === true && stat && stat.isSymbolicLink()) {
    const version = readPackageVersion(dirname(pluginRuntime));
    if (version !== null && liveLinkVersion(home) === version) {
      return;
    }
  }

  const stable = ensureStablePluginRuntime(pluginRuntime, env);

  if (stat && stat.isSymbolicLink()) {
    const target = linkTarget(home);
    if (target) {
      if (target === stable) {
        return;
      }
      const targetStat = lstatSafe(target);
      if (targetStat && target !== stableRuntimeHome(env)) {
        if (isNpmRuntime(target)) {
          return;
        }
        if (!isPluginCacheRuntime(target) && target !== pluginRuntime) {
          return;
        }
      }
    }
  }

  try {
    mkdirSync(dirname(home), { recursive: true });
    rmSync(home, { force: true, recursive: false });
    symlinkSync(stable, home, symlinkType());
  } catch {}
}

function ensureBinOnPath(pluginRuntime, env = process.env) {
  const binDir = join(pluginRuntime, 'claude-plugin', 'bin');
  if (process.platform !== 'win32') {
    try {
      chmodSync(join(binDir, 'paqad-ai'), 0o755);
    } catch {}
  }
  const envFile = env.CLAUDE_ENV_FILE;
  if (typeof envFile === 'string' && envFile.length > 0) {
    try {
      appendFileSync(envFile, `PATH=${binDir}${delimiter}${env.PATH ?? ''}\n`);
    } catch {}
  }
}

const HOME_STAGE_AGENTS = [
  'paqad-planning.md',
  'paqad-specification.md',
  'paqad-development.md',
  'paqad-review.md',
  'paqad-checks.md',
  'paqad-documentation-sync.md',
  'paqad-expert.md',
  'paqad-chief-architect.md',
  'paqad-assessor.md',
  'paqad-improver.md',
  'paqad-adjudicator.md',
];

function claudeAgentsDir(env = process.env) {
  return join(claudeDir(env), 'agents');
}

function removeDeadNpmHookLines(settingsPath = claudeSettingsPath()) {
  let settings;
  try {
    settings = JSON.parse(readFileSync(settingsPath, 'utf8'));
  } catch {
    return;
  }
  const hooks = settings && typeof settings === 'object' ? settings.hooks : undefined;
  if (!hooks || typeof hooks !== 'object') return;
  let changed = false;
  for (const [event, entries] of Object.entries(hooks)) {
    if (!Array.isArray(entries)) continue;
    for (const entry of entries) {
      if (!entry || !Array.isArray(entry.hooks)) continue;
      const kept = entry.hooks.filter((hk) => {
        const script = paqadHookScriptPath(hk && hk.command);
        if (script === null) return true;
        return existsSync(script);
      });
      if (kept.length !== entry.hooks.length) {
        entry.hooks = kept;
        changed = true;
      }
    }
    hooks[event] = entries.filter(
      (entry) => !entry || !Array.isArray(entry.hooks) || entry.hooks.length > 0,
    );
    if (hooks[event].length !== entries.length) changed = true;
  }
  if (changed) {
    try {
      writeFileSync(settingsPath, `${JSON.stringify(settings, null, 2)}\n`);
    } catch {}
  }
}

function pluginSeenPath(env = process.env) {
  const data = env.PAQAD_FRAMEWORK_HOME
    ? dirname(env.PAQAD_FRAMEWORK_HOME)
    : join(homedir(), '.paqad-ai');
  return join(data, 'plugin-seen.json');
}
function writePluginSeen(pluginRoot, env = process.env) {
  try {
    const path = pluginSeenPath(env);
    mkdirSync(dirname(path), { recursive: true });
    const payload = {
      version: readPackageVersion(pluginRoot),
      at: new Date().toISOString(),
      root: pluginRoot,
    };
    writeFileSync(path, JSON.stringify(payload));
  } catch {}
}

function removeHomeStageAgents(agentsDir = claudeAgentsDir()) {
  for (const name of HOME_STAGE_AGENTS) {
    try {
      rmSync(join(agentsDir, name), { force: true });
    } catch {}
  }
}

const UPDATE_THROTTLE_MS = 6 * 60 * 60 * 1000;

function frameworkVersionTxtVersion(projectRoot) {
  try {
    const txt = readFileSync(join(projectRoot, '.paqad', 'framework-version.txt'), 'utf8');
    const m = txt.match(/^version=(.*)$/m);
    return m ? m[1].trim() : null;
  } catch {
    return null;
  }
}

function shouldRefreshVersion(pluginVersion, frameworkVersion) {
  if (!pluginVersion) return false;
  if (!frameworkVersion) return true;
  return compareVersions(pluginVersion, frameworkVersion) > 0;
}

/* v8 ignore start -- spawns the real detached `update --silent`; the decision around it is unit
   tested through the injected runUpdate seam and the real run is covered by manual sign-off. */
function spawnSilentUpdate(pluginRoot, projectRoot, extraArgs = []) {
  const cli = join(pluginRoot, 'dist', 'cli', 'index.js');
  const child = spawn(
    process.execPath,
    [cli, 'update', '--silent', '--project-root', projectRoot, ...extraArgs],
    { detached: true, stdio: 'ignore', windowsHide: true },
  );
  child.unref();
}
/* v8 ignore stop */

export const CODEX_UPDATE_ARGS = Object.freeze(['--codex-plugin']);

function maybeRefreshVersion(pluginRoot, projectRoot, deps = {}, updateArgs = []) {
  const now = deps.now ?? Date.now;
  const runUpdate = deps.runUpdate ?? spawnSilentUpdate;
  const pluginVersion = readPackageVersion(pluginRoot);
  const frameworkVersion = frameworkVersionTxtVersion(projectRoot);
  if (!shouldRefreshVersion(pluginVersion, frameworkVersion)) return 'current';
  const lock = join(projectRoot, '.paqad', 'locks', 'update.lock');
  const existing = lstatSafe(lock);
  if (existing && now() - existing.mtimeMs < UPDATE_THROTTLE_MS) return 'throttled';
  try {
    mkdirSync(dirname(lock), { recursive: true });
    writeFileSync(lock, String(process.pid));
  } catch {
    return 'throttled';
  }
  runUpdate(pluginRoot, projectRoot, [...updateArgs]);
  return 'started';
}

function runtimeVersion(projectRoot, env) {
  let target;
  try {
    target = readFileSync(join(projectRoot, '.paqad', 'framework-path.txt'), 'utf8').trim();
  } catch {
    return null;
  }
  if (target === '') return null;
  const resolved = target.startsWith('~/') ? join(env.HOME ?? homedir(), target.slice(2)) : target;
  return readPackageVersion(resolved) ?? readPackageVersion(dirname(resolved));
}

function reportVersionMismatch(pluginRoot, projectRoot, env, deps, bundled = false) {
  const plugin = readPackageVersion(pluginRoot);
  const runtime = runtimeVersion(projectRoot, env);
  if (!plugin || !runtime || plugin === runtime) return;
  const logLine = `paqad: plugin ${plugin} and runtime ${runtime} differ; run \`paqad-ai update\``;
  appendHooksLog(projectRoot, logLine);
  const name = bundleDisplayName(projectRoot);
  // UPD-2: inside a bundle the fix is the bundling plugin's own update.
  const line = bundled
    ? `${name}: plugin ${plugin} and runtime ${runtime} differ; update the ${name} plugin`
    : logLine;
  (deps.print ?? ((text) => process.stdout.write(`${text}\n`)))(line);
}

/**
 * The bundle.yaml part of a session start (B3 to B5). Returns 'stop' in hint mode after
 * the one hint line, else the mode. Bundled mode repoints the bundle's own link and never
 * the machine-wide one (DEC-4).
 */
export function bundleSessionStart(pluginRoot, env, payload, deps = {}) {
  const print = deps.print ?? ((text) => process.stdout.write(`${text}\n`));
  const projectRoot = resolveProjectRoot(env, payload);
  const mode = bundleMode(projectRoot, deps.running ?? runningCopyFromEnv(env));
  if (mode === 'hint') {
    if (!isPaqadDisabled(projectRoot, env)) print(hintLine(bundlePluginId(projectRoot)));
    return 'stop';
  }
  const refused = bundleConfigWarning(projectRoot);
  if (refused) print(refused);
  if (mode === 'bundled') {
    const stable = ensureStablePluginRuntime(join(pluginRoot, 'runtime'), env);
    repointBundleLink(bundlePluginId(projectRoot), stable, env.HOME ?? homedir());
  }
  return mode;
}

function bundleAfterOnboarded(pluginRoot, projectRoot, env, payload, deps, mode) {
  const print = deps.print ?? ((text) => process.stdout.write(`${text}\n`));
  if (isPaqadDisabled(projectRoot, env)) return;
  const warning = checksOffWarning(projectRoot, sessionIdFrom(payload, env), env.HOME ?? homedir());
  if (warning) print(warning);
  for (const line of keepManagedVersion(
    projectRoot,
    mode === 'bundled' ? readPackageVersion(pluginRoot) : null,
  )) {
    print(line);
  }
}

export function runPluginSessionStart(env = process.env, payload = undefined, deps = {}) {
  const pluginRoot = env.CLAUDE_PLUGIN_ROOT;
  if (!pluginRoot) {
    return;
  }
  const pluginRuntime = join(pluginRoot, 'runtime');
  writePluginSeen(pluginRoot, env);
  const mode = bundleSessionStart(pluginRoot, env, payload, deps);
  if (mode === 'stop') return;
  (deps.tick ?? maybeSpawnMigrationTick)({
    source: 'plugin',
    sessionId: sessionIdFrom(payload, env),
    cliPath: join(pluginRoot, 'dist', 'cli', 'index.js'),
    env,
  });
  if (mode !== 'bundled') repointFrameworkLink(pluginRuntime, env);

  const projectRoot = resolveProjectRoot(env, payload);
  if (!isProjectOnboarded(projectRoot)) {
    ensureBinOnPath(pluginRuntime, env);
    return;
  }

  if (pluginStandsDownPassive(payload, env)) {
    return;
  }
  writePluginActiveMarker(payload, env);
  if (pluginRootStandsDown(payload, env)) {
    return;
  }
  ensureBinOnPath(pluginRuntime, env);
  removeDeadNpmHookLines(claudeSettingsPath(env));
  removeHomeStageAgents(claudeAgentsDir(env));
  bundleAfterOnboarded(pluginRoot, projectRoot, env, payload, deps, mode);
  // UPD-1: no self-update inside a bundle.
  if (mode !== 'bundled') maybeRefreshVersion(pluginRoot, projectRoot, deps);
  reportVersionMismatch(pluginRoot, projectRoot, env, deps, mode === 'bundled');
}

export const CODEX_HOST = 'codex-cli';

export const CODEX_NOT_SET_UP_LINE = `${DISPLAY_NAME} is installed but this project isn't set up for ${DISPLAY_NAME} yet. Run paqad-ai onboard to set it up.`;

export const CODEX_RESTART_LINE = `${DISPLAY_NAME} just wrote its Codex agents into .codex/agents. Tell the developer to restart Codex before the first change, so Codex loads them.`;

export function codexActiveLine(version) {
  return `${DISPLAY_NAME} ${version ?? 'unknown'} hooks are active in this Codex session.`;
}

function codexPluginRoot(env = process.env) {
  for (const value of [env.PLUGIN_ROOT, env.CLAUDE_PLUGIN_ROOT]) {
    if (typeof value === 'string' && value.trim() !== '') return value;
  }
  return null;
}

function writeJsonBySwap(path, value) {
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, { flag: 'wx' });
  try {
    renameSync(temp, path);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

const RETIRED_CODEX_HOOK_FILES = ['verification-record.mjs', 'rule-script-enforce.mjs'];

let paqadHookFileNames = null;

function paqadHookFiles() {
  if (paqadHookFileNames) return paqadHookFileNames;
  const names = new Set(RETIRED_CODEX_HOOK_FILES);
  try {
    for (const name of readdirSync(dirname(fileURLToPath(import.meta.url)))) {
      if (name.endsWith('.mjs')) names.add(name);
    }
  } catch {}
  paqadHookFileNames = names;
  return names;
}

function isPaqadRuntimeHookCommand(command) {
  const script = paqadHookScriptPath(command);
  if (script === null) return false;
  const path = script.replaceAll('\\', '/');
  return basename(dirname(path)) === 'hooks' && paqadHookFiles().has(basename(path));
}

function removeNpmCodexHookEntries(projectRoot) {
  const path = join(projectRoot, '.codex', 'hooks.json');
  const dir = lstatSafe(join(projectRoot, '.codex'));
  const file = lstatSafe(path);
  if (!dir || dir.isSymbolicLink() || !file || !file.isFile()) return false;
  let settings;
  try {
    settings = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return false;
  }
  const hooks = settings && typeof settings === 'object' ? settings.hooks : undefined;
  if (!hooks || typeof hooks !== 'object' || Array.isArray(hooks)) return false;
  let changed = false;
  for (const [event, entries] of Object.entries(hooks)) {
    if (!Array.isArray(entries)) continue;
    const kept = [];
    for (const entry of entries) {
      if (!entry || !Array.isArray(entry.hooks)) {
        kept.push(entry);
        continue;
      }
      const inner = entry.hooks.filter((hk) => !isPaqadRuntimeHookCommand(hk && hk.command));
      if (inner.length !== entry.hooks.length) changed = true;
      if (inner.length > 0) kept.push({ ...entry, hooks: inner });
    }
    if (kept.length > 0) hooks[event] = kept;
    else delete hooks[event];
  }
  if (!changed) return false;
  try {
    writeJsonBySwap(path, settings);
    return true;
  } catch {
    return false;
  }
}

function sayOncePerSession(projectRoot, payload, env, name) {
  const sid = sessionIdFrom(payload, env);
  if (!sid || /[\\/]|^\.\.?$/.test(sid)) return true;
  try {
    const dir = join(projectRoot, '.paqad', 'session', name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, sid), new Date().toISOString(), { flag: 'wx' });
    return true;
  } catch {
    return false;
  }
}

async function importProjectRefresh() {
  return import(new URL('../../dist/stage-isolation/project-refresh.js', import.meta.url).href);
}

export async function runCodexPluginSessionStart(
  env = process.env,
  payload = undefined,
  deps = {},
) {
  const print = deps.print ?? ((text) => process.stdout.write(`${text}\n`));
  const pluginRoot = codexPluginRoot(env);
  if (!pluginRoot) {
    return;
  }
  const pluginRuntime = join(pluginRoot, 'runtime');
  writePluginSeen(pluginRoot, env);
  const mode = bundleSessionStart(pluginRoot, env, payload, { ...deps, print });
  if (mode === 'stop') return;
  if (mode !== 'bundled') repointFrameworkLink(pluginRuntime, env, { keepLiveSameVersion: true });

  const projectRoot = resolveProjectRoot(env, payload);
  if (isPaqadDisabled(projectRoot, env)) {
    return;
  }
  const onboarded = isProjectOnboarded(projectRoot);
  if (!onboarded && !onboardingJourneyExists(projectRoot)) {
    print(CODEX_NOT_SET_UP_LINE);
    return;
  }
  writePluginActiveMarker(payload, env);
  if (pluginRootStandsDown(payload, env)) {
    return;
  }
  removeNpmCodexHookEntries(projectRoot);
  let refresh = null;
  try {
    refresh = await (deps.loadRefresh ?? importProjectRefresh)();
  } catch (error) {
    appendHooksLog(
      projectRoot,
      `plugin-session-start: codex refresh not loaded: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  let created = 0;
  if (refresh) {
    try {
      const result = refresh.refreshCodexPluginProjectFiles(projectRoot, {
        pluginRoot,
        onPath: deps.onPath,
      });
      created = result.created.length;
      if (result.symlinks.length > 0 || result.failed.length > 0) {
        appendHooksLog(
          projectRoot,
          `plugin-session-start: codex refresh skipped ${[...result.symlinks, ...result.failed].join(', ')}`,
        );
      }
    } catch (error) {
      appendHooksLog(
        projectRoot,
        `plugin-session-start: codex refresh failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  print(codexActiveLine(readPackageVersion(pluginRoot)));
  if (created > 0) {
    print(CODEX_RESTART_LINE);
  }
  const notice = refresh ? refresh.codexPaqadAiNotice(pluginRoot, deps.onPath) : null;
  if (notice && sayOncePerSession(projectRoot, payload, env, 'codex-path-notice.d')) {
    print(notice);
  }
  if (onboarded) {
    bundleAfterOnboarded(pluginRoot, projectRoot, env, payload, { ...deps, print }, mode);
    if (mode !== 'bundled') maybeRefreshVersion(pluginRoot, projectRoot, deps, CODEX_UPDATE_ARGS);
    reportVersionMismatch(pluginRoot, projectRoot, env, { ...deps, print }, mode === 'bundled');
  }
}

export const __test = {
  removeNpmCodexHookEntries,
  isPaqadRuntimeHookCommand,
  codexPluginRoot,
  liveLinkVersion,
  compareVersions,
  readPackageVersion,
  repointFrameworkLink,
  ensureStablePluginRuntime,
  stableRuntimeHome,
  isNpmRuntime,
  isPluginCacheRuntime,
  ensureBinOnPath,
  frameworkHome,
  symlinkType,
  hasLiveNpmHookLines,
  projectClaudeSettingsPaths,
  anyLiveNpmHookLines,
  pluginSeenPath,
  writePluginSeen,
  removeDeadNpmHookLines,
  removeHomeStageAgents,
  paqadHookScriptPath,
  claudeDir,
  shouldRefreshVersion,
  frameworkVersionTxtVersion,
  maybeRefreshVersion,
};

if (isDirectEntry(import.meta.url)) {
  try {
    let payload;
    try {
      payload = parseHookPayload(readFileSync(0, 'utf8'));
    } catch {
      payload = undefined;
    }
    if (process.argv[2] === CODEX_HOST) {
      await runCodexPluginSessionStart(process.env, payload);
    } else {
      runPluginSessionStart(process.env, payload);
    }
  } catch {}
}
