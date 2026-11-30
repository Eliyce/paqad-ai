import { chalkStderr } from 'chalk';
import { Command, Option } from 'commander';

import { runPrune, type PruneItem, type PruneResult } from '@/feature-evidence/housekeeping.js';
import { GIT_CHECKPOINT_REFS } from '@/stage-evidence/checkpoint.js';

const KIND_LABELS: Record<PruneItem['kind'], string> = {
  'session-file': 'session file',
  bundle: 'change bundle',
  'checkpoint-ref': 'checkpoint ref',
};

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(1)} ${units[unit]}`;
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}

export function renderPruneText(result: PruneResult): string {
  const lines: string[] = [];
  if (result.status === 'blocked' || result.status === 'busy' || result.status === 'disabled') {
    const nothing = result.dry_run ? 'Would remove nothing' : 'Removed nothing';
    lines.push(`${nothing}: ${result.reason ?? result.status}.`);
    if (result.status === 'blocked') {
      lines.push('Run paqad-ai prune again once the lane has stopped.');
    }
  } else {
    const verb = result.dry_run ? 'Would remove' : 'Removed';
    lines.push(
      `${verb} ${plural(result.items.length, 'item')}, freeing ${formatBytes(result.bytes)}.`,
    );
    for (const item of result.items) {
      lines.push(`  ${KIND_LABELS[item.kind]}  ${item.path}  ${formatBytes(item.bytes)}`);
    }
    if (result.status === 'stopped') {
      lines.push(
        `Stopped early (${result.reason ?? 'stopped'}); ${plural(result.remaining, 'item')} left for next time.`,
      );
    }
  }
  if (result.refused.length > 0) {
    lines.push(`Left alone ${plural(result.refused.length, 'path')} it may not remove:`);
    for (const refusal of result.refused) lines.push(`  ${refusal.path}  (${refusal.reason})`);
  }
  return `${lines.join('\n')}\n`;
}

interface PruneOptions {
  dryRun?: boolean;
  json?: boolean;
  housekeeping?: boolean;
  projectRoot: string;
}

export function createPruneCommand(): Command {
  return new Command('prune')
    .description(
      'Remove the files of ended sessions and old closed change bundles from .paqad/, within the housekeeping limits',
    )
    .option('--dry-run', 'List what would go and the space it frees, and remove nothing')
    .option('--json', 'Print the result as JSON')
    .option('--project-root <path>', 'Project root', process.cwd())
    .addOption(new Option('--housekeeping', 'Run as the background housekeeping pass').hideHelp())
    .action((options: PruneOptions) => {
      try {
        const result = runPrune(options.projectRoot, {
          origin: options.housekeeping === true ? 'housekeeping' : 'prune',
          dryRun: options.dryRun === true,
          checkpoints: GIT_CHECKPOINT_REFS,
        });
        if (options.housekeeping === true) return;
        process.stdout.write(
          options.json === true ? `${JSON.stringify(result, null, 2)}\n` : renderPruneText(result),
        );
      } catch (error) {
        process.stderr.write(
          `${chalkStderr.red(error instanceof Error ? error.message : String(error))}\n`,
        );
        process.exitCode = 1;
      }
    });
}
