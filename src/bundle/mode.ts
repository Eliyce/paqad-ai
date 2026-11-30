import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';

import { getPackageRoot } from '@/core/runtime-paths.js';

import { bundleSlug, DEFAULT_PLUGIN_ID, readBundleConfig } from './config.js';

export type BundleMode = 'bundled' | 'hint' | 'none';

function manifestName(root: string): string | undefined {
  for (const dir of ['.claude-plugin', '.codex-plugin']) {
    const path = join(root, dir, 'plugin.json');
    if (!existsSync(path)) continue;
    try {
      const parsed = JSON.parse(readFileSync(path, 'utf8')) as { name?: unknown } | null;
      if (typeof parsed?.name === 'string') return parsed.name;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function segments(path: string): string[] {
  let real = resolve(path);
  try {
    real = realpathSync(real);
  } catch {
    // keep the resolved path
  }
  return real.split(sep).filter((part) => part !== '');
}

/**
 * The plugin id a running copy belongs to, from its root. Recognised layouts:
 * `.../plugins/cache/<market>/<plugin>/<version>` (Claude Code and Codex), with the
 * manifest's name agreeing when one is there. Anything else is not a plugin root.
 */
export function pluginIdFromRoot(root: string): string | undefined {
  const parts = segments(root);
  for (let i = parts.length - 4; i >= 0; i -= 1) {
    if (parts[i] !== 'cache' || parts[i - 1] !== 'plugins') continue;
    if (i + 3 !== parts.length - 1) continue;
    const market = parts[i + 1];
    const plugin = parts[i + 2];
    if (!market || !plugin) return undefined;
    const name = manifestName(resolve(root));
    if (name !== undefined && name !== plugin) return undefined;
    return `${plugin}@${market}`;
  }
  return undefined;
}

/** True when the root is the stable data copy or bundle link of the given plugin. */
export function rootBelongsToPlugin(root: string, pluginId: string): boolean {
  if (pluginIdFromRoot(root) === pluginId) return true;
  const [plugin, market] = pluginId.split('@');
  const dataName = `${plugin}-${market}`;
  const raw = resolve(root).split(sep);
  const parts = segments(root);
  for (const list of [raw, parts]) {
    for (let i = 0; i < list.length - 1; i += 1) {
      if (list[i] === 'data' && list[i - 1] === 'plugins' && list[i + 1] === dataName) return true;
      if (
        list[i] === 'bundles' &&
        list[i - 1] === '.paqad-ai' &&
        list[i + 1] === bundleSlug(pluginId)
      ) {
        return true;
      }
    }
  }
  return false;
}

export interface RunningCopy {
  /** Plugin roots and data folders the host handed this process, plus the package root. */
  roots: string[];
}

export function runningCopyFromEnv(env: NodeJS.ProcessEnv = process.env): RunningCopy {
  const roots: string[] = [];
  for (const key of ['CLAUDE_PLUGIN_ROOT', 'PLUGIN_ROOT', 'CLAUDE_PLUGIN_DATA', 'PLUGIN_DATA']) {
    const value = env[key]?.trim();
    if (value) roots.push(value);
  }
  try {
    roots.push(getPackageRoot());
  } catch {
    // no package root: nothing to add
  }
  return { roots };
}

/**
 * The one place the mode is decided. bundled: a valid bundle.yaml and the running copy is
 * the plugin it names. hint: bundle.yaml is there but another copy runs (paqad's own
 * plugin or the npm install). none: no bundle.yaml, or a refused one.
 */
export function bundleMode(
  projectRoot: string,
  running: RunningCopy = runningCopyFromEnv(),
): BundleMode {
  const read = readBundleConfig(projectRoot);
  if (read.status !== 'valid') return 'none';
  const pluginId = read.config.pluginId;
  if (pluginId === DEFAULT_PLUGIN_ID) return 'none';
  return running.roots.some((root) => rootBelongsToPlugin(root, pluginId)) ? 'bundled' : 'hint';
}
