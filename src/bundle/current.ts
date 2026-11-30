import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

import { displayName } from './config.js';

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
