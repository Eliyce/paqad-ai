import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { PATHS } from '@/core/constants/paths.js';
import { resolveFrameworkConfig } from '@/core/framework-config.js';

export const AUTO_SNAPSHOT_FILE = join(PATHS.EVIDENCE_LEDGER_DIR, 'decision-auto.json');

export function autoDecisionsEnabled(
  projectRoot: string,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return resolveFrameworkConfig(projectRoot, env).decisions.auto === true;
}

function readSnapshots(projectRoot: string): Record<string, boolean> {
  const path = join(projectRoot, AUTO_SNAPSHOT_FILE);
  if (!existsSync(path)) return {};
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as Record<string, boolean>;
  } catch {
    return {};
  }
}

export function recordAutoAtStart(projectRoot: string, change: string): void {
  const snapshots = readSnapshots(projectRoot);
  if (change in snapshots) return;
  const path = join(projectRoot, AUTO_SNAPSHOT_FILE);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(
    path,
    `${JSON.stringify({ ...snapshots, [change]: autoDecisionsEnabled(projectRoot) }, null, 2)}\n`,
  );
}

export function autoAppliesToChange(
  projectRoot: string,
  change: string | null | undefined,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (!change || !autoDecisionsEnabled(projectRoot, env)) return false;
  return readSnapshots(projectRoot)[change] === true;
}
