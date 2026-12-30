import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { PATHS } from '@/core/constants/paths.js';
import type { DeliveryShell } from '@/delivery/runner.js';

export function decisionFilesOfChange(projectRoot: string, changeKey: string): string[] {
  const files: string[] = [];
  for (const dir of [PATHS.DECISIONS_PENDING_DIR, PATHS.DECISIONS_RESOLVED_DIR]) {
    const abs = join(projectRoot, dir);
    if (!existsSync(abs)) continue;
    for (const name of readdirSync(abs)
      .filter((entry) => entry.endsWith('.json'))
      .sort()) {
      try {
        const packet = JSON.parse(readFileSync(join(abs, name), 'utf8')) as { change?: unknown };
        if (packet.change === changeKey) files.push(`${dir}/${name}`);
      } catch {}
    }
  }
  return files;
}

export async function uncommittedDecisionFiles(
  projectRoot: string,
  changeKey: string,
  shell: Pick<DeliveryShell, 'run'>,
): Promise<string[]> {
  const files = decisionFilesOfChange(projectRoot, changeKey);
  if (files.length === 0) return [];
  const status = await shell.run('git', [
    'status',
    '--porcelain',
    '--untracked-files=all',
    '--',
    PATHS.DECISIONS_DIR,
  ]);
  if (status.exitCode !== 0) return [];
  const dirty = new Set(
    status.stdout
      .split('\n')
      .map((line) => line.slice(3).trim())
      .filter((line) => line !== ''),
  );
  return files.filter((file) => dirty.has(file));
}

export function uncommittedDecisionMessage(files: readonly string[]): string {
  return `Decision files of this change are not committed yet: ${files.join(', ')}. Commit them with the change, then open the PR.`;
}
