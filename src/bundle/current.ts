import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

import {
  DEFAULT_AGENT_PREFIX,
  DEFAULT_NAMESPACE,
  displayName,
  validBundleConfig,
} from './config.js';

let cachedRoot: string | undefined;
let cachedName: string | undefined;

function findProjectRoot(start: string): string {
  let dir = resolve(start);
  for (;;) {
    if (existsSync(join(dir, '.paqad'))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return resolve(start);
    dir = parent;
  }
}

/** The project this CLI process works in: the env override, else the nearest .paqad folder. */
export function currentProjectRoot(env: NodeJS.ProcessEnv = process.env): string {
  cachedRoot ??= env.PAQAD_PROJECT_ROOT?.trim() || findProjectRoot(process.cwd());
  return cachedRoot;
}

/**
 * The display name for person-facing CLI lines (NAME-1). Read once per process from the
 * project's bundle.yaml; "paqad" without one. Logs and evidence never use it (NAME-3).
 */
export function currentDisplayName(): string {
  if (cachedName === undefined) {
    try {
      cachedName = displayName(currentProjectRoot());
    } catch {
      cachedName = 'paqad';
    }
  }
  return cachedName;
}

/** Point the process at a project (commands that take --root call this); clears the cache. */
export function useDisplayNameRoot(projectRoot: string | undefined): void {
  cachedRoot = projectRoot === undefined ? undefined : resolve(projectRoot);
  cachedName = undefined;
}

/**
 * A stage agent's name in paqad's own spelling: the project's namespace and prefix (from
 * bundle.yaml) map to paqad: and paqad-, so every recogniser checks one form (FR-10).
 */
export function canonicalAgentName(
  name: string,
  projectRoot: string = currentProjectRoot(),
): string {
  const config = validBundleConfig(projectRoot);
  let out = name;
  if (config && out.startsWith(`${config.namespace}:`)) {
    out = `${DEFAULT_NAMESPACE}:${out.slice(config.namespace.length + 1)}`;
  }
  const bare = out.startsWith(`${DEFAULT_NAMESPACE}:`)
    ? out.slice(DEFAULT_NAMESPACE.length + 1)
    : out;
  const head = out.slice(0, out.length - bare.length);
  if (
    config &&
    config.agentPrefix !== DEFAULT_AGENT_PREFIX &&
    bare.startsWith(config.agentPrefix)
  ) {
    return `${head}${DEFAULT_AGENT_PREFIX}${bare.slice(config.agentPrefix.length)}`;
  }
  return out;
}
