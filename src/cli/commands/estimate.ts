import { Command, Option } from 'commander';

import {
  ESTIMATE_LANES,
  computeEstimate,
  estimateLine,
  estimateReport,
  type Estimate,
  type EstimateLane,
  type EstimateOptions as HistoryOptions,
} from '@/cost/estimate.js';

interface EstimateOptions {
  lane: EstimateLane;
  json?: boolean;
  projectRoot: string;
}

export interface EstimateCommandResult extends Estimate {
  description: string;
  line: string;
}

export function estimateResult(
  projectRoot: string,
  description: string,
  lane: EstimateLane,
  history: Pick<HistoryOptions, 'clock'> = {},
): EstimateCommandResult {
  const estimate = computeEstimate(projectRoot, { ...history, lane });
  return { description, ...estimate, line: estimateLine(estimate) };
}

export function renderEstimateText(result: EstimateCommandResult): string {
  const lines = estimateReport(result);
  const what = result.description.trim();
  return `${[...(what ? [`For: ${what}`] : []), ...lines].join('\n')}\n`;
}

export function createEstimateCommand(history: Pick<HistoryOptions, 'clock'> = {}): Command {
  return new Command('estimate')
    .description(
      'Print the time, tokens and money a described change would likely take, from this project’s past changes, without starting it',
    )
    .argument('[description]', 'The change in a few words', '')
    .addOption(
      new Option('--lane <lane>', 'The lane the change would run on')
        .choices([...ESTIMATE_LANES])
        .default('full'),
    )
    .option('--json', 'Print the estimate as JSON')
    .option('--project-root <path>', 'Project root', process.cwd())
    .action((description: string, options: EstimateOptions) => {
      const result = estimateResult(options.projectRoot, description, options.lane, history);
      process.stdout.write(
        options.json === true ? `${JSON.stringify(result, null, 2)}\n` : renderEstimateText(result),
      );
    });
}
