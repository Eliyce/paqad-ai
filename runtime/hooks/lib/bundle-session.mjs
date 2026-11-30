// What a session start does about .paqad/configs/bundle.yaml (B3, B4, B5): repoint the
// bundle's own framework link, warn when checks are off, keep the managed version, and
// print the one hint line when another product manages the project.
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

import { bundleSlug, displayName, managedVersion, validBundleConfig } from './bundle-config.mjs';

export const HINT_LINE = 'This project is managed by a product built on paqad; use its plugin.';

export function hintLine(pluginId) {
  return `${HINT_LINE} (${pluginId})`;
}

export function bundleLinkPath(pluginId, home = homedir()) {
  return join(home, '.paqad-ai', 'bundles', bundleSlug(pluginId), 'current');
}

/**
 * Point the bundle link at the plugin's own data copy with an atomic swap: a new link is
 * made beside it and renamed over it, so a reader never sees it missing (FR-11, AC-20).
 * The target only ever comes from the running plugin, never from a committed file.
 */
export function repointBundleLink(pluginId, target, home = homedir()) {
  const link = bundleLinkPath(pluginId, home);
  const bundles = resolve(home, '.paqad-ai', 'bundles');
  if (!resolve(link).startsWith(`${bundles}/`) && !resolve(link).startsWith(`${bundles}\\`)) {
    return false;
  }
  try {
    if (readlinkSync(link) === target) return true;
  } catch {
    // no link yet
  }
  const temp = `${link}.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`;
  try {
    mkdirSync(dirname(link), { recursive: true });
    symlinkSync(target, temp, process.platform === 'win32' ? 'junction' : 'dir');
    renameSync(temp, link);
    return true;
  } catch {
    rmSync(temp, { force: true });
    return false;
  }
}

function resolveReference(reference, home) {
  return reference.startsWith('~/') ? join(home, reference.slice(2)) : reference;
}

/** True when .paqad/framework-path.txt names something that is not there (FW-4). */
export function frameworkMissing(projectRoot, home = homedir()) {
  let reference;
  try {
    reference = readFileSync(join(projectRoot, '.paqad', 'framework-path.txt'), 'utf8').trim();
  } catch {
    return true;
  }
  if (reference === '' || reference.includes('$')) return reference === '';
  return !existsSync(resolveReference(reference, home));
}

export function checksOffLine(name) {
  return `Checks are off: ${name} missing. Install or turn on the ${name} plugin, or run paqad-ai join, then start a new session.`;
}

function onceForSession(projectRoot, sessionId, what) {
  if (!sessionId || /[\\/]|^\.\.?$/.test(sessionId)) return true;
  try {
    const dir = join(projectRoot, '.paqad', 'session', what);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, sessionId), new Date().toISOString(), { flag: 'wx' });
    return true;
  } catch {
    return false;
  }
}

/** The loud warning, once per session; the next session start tries again (FR-12). */
export function checksOffWarning(projectRoot, sessionId, home = homedir()) {
  if (!frameworkMissing(projectRoot, home)) return null;
  if (!onceForSession(projectRoot, sessionId, 'checks-off')) return null;
  return checksOffLine(displayName(projectRoot));
}

const PAQAD_YAML = join('.paqad', 'configs', 'paqad.yaml');
const MANAGED_RECORD = join('.paqad', 'session', 'bundle-managed-version');
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-[0-9A-Za-z.-]+)?$/;

export function readMinimumVersion(projectRoot) {
  let text;
  try {
    text = readFileSync(join(projectRoot, PAQAD_YAML), 'utf8');
  } catch {
    return undefined;
  }
  // A line scan, not one regex: a lazy multi-line pattern here can backtrack exponentially.
  let inUpdates = false;
  for (const line of text.split(/\r?\n/)) {
    if (/^updates:\s*$/.test(line)) {
      inUpdates = true;
      continue;
    }
    if (!inUpdates) continue;
    if (line.trim() === '') continue;
    if (!/^[ \t]/.test(line)) break;
    const match = /^[ \t]+minimum_version:[ \t]*["']?([^"'\s#]+)/.exec(line);
    if (match) return match[1];
  }
  return undefined;
}

/** Write updates.minimum_version the way setTeamConfigValue lays it out. */
export function writeMinimumVersion(projectRoot, version) {
  if (!SEMVER.test(version)) return false;
  const path = join(projectRoot, PAQAD_YAML);
  let text;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    text = '';
  }
  let next;
  if (/^[ \t]+minimum_version:.*$/m.test(text) && /^updates:/m.test(text)) {
    next = text.replace(/^([ \t]+minimum_version:).*$/m, `$1 ${version}`);
  } else if (/^updates:[ \t]*$/m.test(text)) {
    next = text.replace(/^updates:[ \t]*$/m, `updates:\n  minimum_version: ${version}`);
  } else {
    next = `${text}${text === '' || text.endsWith('\n') ? '' : '\n'}updates:\n  minimum_version: ${version}\n`;
  }
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, next);
  return true;
}

function compare(a, b) {
  const pa = a.split(/[.-]/).map((part) => Number.parseInt(part, 10) || 0);
  const pb = b.split(/[.-]/).map((part) => Number.parseInt(part, 10) || 0);
  for (let i = 0; i < 3; i += 1) if (pa[i] !== pb[i]) return pa[i] < pb[i] ? -1 : 1;
  return 0;
}

/**
 * Keep updates.minimum_version equal to bundle.yaml's managed_version (VER-1, VER-2), and
 * say when the pin outlives a removed bundle.yaml (FR-15). Returns the lines to show.
 */
export function keepManagedVersion(projectRoot, installedVersion) {
  const lines = [];
  const config = validBundleConfig(projectRoot);
  const pinned = readMinimumVersion(projectRoot);
  const record = join(projectRoot, MANAGED_RECORD);
  if (!config) {
    if (existsSync(record) && pinned !== undefined) {
      lines.push(
        `The version is still fixed at ${pinned} by updates.minimum_version. Clear it with paqad-ai config set updates.minimum_version latest if you no longer want it.`,
      );
    }
    return lines;
  }
  const managed = managedVersion(projectRoot);
  if (managed === undefined) return lines;
  const name = config.displayName;
  if (pinned !== managed) {
    if (!writeMinimumVersion(projectRoot, managed)) return lines;
    lines.push(
      pinned === undefined
        ? `${name} manages the engine version: updates.minimum_version set to ${managed}.`
        : `${name} manages the engine version: updates.minimum_version was ${pinned}, reset to ${managed}.`,
    );
  }
  if (installedVersion && SEMVER.test(installedVersion) && compare(managed, installedVersion) < 0) {
    lines.push(
      `${name} pins version ${managed}, older than the installed ${installedVersion}; applying ${managed}.`,
    );
  }
  try {
    mkdirSync(dirname(record), { recursive: true });
    writeFileSync(record, `${config.pluginId} ${managed}\n`);
  } catch {
    // the notice after removal is best effort
  }
  return lines;
}

export function linkIsDangling(path) {
  try {
    lstatSync(path);
  } catch {
    return true;
  }
  return !existsSync(path);
}
