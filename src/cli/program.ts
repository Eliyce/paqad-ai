import { Command } from 'commander';

import { legacyAfterWindowLines } from '@/core/team-config-report.js';
import { VERSION } from '@/index.js';

import { createAuditCommand } from './commands/audit.js';
import { createCapabilitiesCommand } from './commands/capabilities.js';
import { createChecksCommand } from './commands/checks.js';
import { createComplianceCommand } from './commands/compliance.js';
import { createDuplicationCommand } from './commands/duplication.js';
import { createDashboardCommand } from './commands/dashboard.js';
import { createDeliveryCommand } from './commands/delivery.js';
import { createGitWorkflowCommand } from './commands/git-workflow.js';
import { createDeliveryLinkCommand } from './commands/delivery-link.js';
import { createDiscoveryCommand } from './commands/discovery.js';
import { createDisableCommand } from './commands/disable.js';
import { createDoctorCommand } from './commands/doctor.js';
import { createPluginCommand } from './commands/plugin.js';
import { createEnableCommand } from './commands/enable.js';
import { createEvidenceCommand } from './commands/evidence.js';
import { createFeatureCommand } from './commands/feature.js';
import { createFixCommand } from './commands/fix.js';
import { createHldCommand } from './commands/hld.js';
import { createSkillCommand } from './commands/skill.js';
import { createAgentCommand } from './commands/agent.js';
import { createGraphCommand } from './commands/graph.js';
import { createHealthCommand } from './commands/health.js';
import { createHookCommand } from './commands/hook.js';
import { createIndexCommand } from './commands/index-cmd.js';
import { createInstallCommand } from './commands/install.js';
import { createIntakeCommand } from './commands/intake.js';
import { createJoinCommand } from './commands/join.js';
import { createLaneCommand } from './commands/lane.js';
import { createManagedSettingsCommand } from './commands/managed-settings.js';
import { createMetricsCommand } from './commands/metrics.js';
import { createModuleDecisionsCommand } from './commands/module-decisions.js';
import { createModuleEventsCommand } from './commands/module-events.js';
import { createModuleHealthCommand } from './commands/module-health.js';
import { createModuleMapCommand } from './commands/module-map.js';
import { createNewProjectCommand } from './commands/new-project.js';
import { createOnboardCommand } from './commands/onboard.js';
import { createOnboardingCommand } from './commands/onboarding.js';
import { createReviewRunCommand } from './commands/review-run.js';
import { createPatternsCommand } from './commands/patterns.js';
import { createPacksCommand } from './commands/packs.js';
import { createPlanCommand } from './commands/plan.js';
import { createPreflightCommand } from './commands/preflight.js';
import { createEstimateCommand } from './commands/estimate.js';
import { createPruneCommand } from './commands/prune.js';
import { createReportCommand } from './commands/report.js';
import { createReviewCommand } from './commands/review.js';
import { createConfigCommand } from './commands/config.js';
import { createDebtCommand } from './commands/debt.js';
import { createDecisionCommand } from './commands/decision.js';
import { createRagCommand } from './commands/rag.js';
import { createRagEvidenceCommand } from './commands/rag-evidence.js';
import { createRefreshCommand } from './commands/refresh.js';
import { createResumeCommand } from './commands/resume.js';
import { createRouteCommand } from './commands/route.js';
import { createRulesCommand } from './commands/rules.js';
import { createSetupCommand } from './commands/setup.js';
import { createSitemapCommand } from './commands/sitemap.js';
import { createSpecCommand } from './commands/spec.js';
import { createStageCommand } from './commands/stage.js';
import { createStatusCommand } from './commands/status.js';
import { createVisualEvidenceCommand } from './commands/visual-evidence.js';
import { createUpdateCommand } from './commands/update.js';
import { isHudRefreshVerb, refreshHudSnapshot } from '@/hud/refresh.js';

export function createProgram(): Command {
  const program = new Command();

  program
    .name('paqad-ai')
    .description('AI Agency Framework for software agencies')
    .version(VERSION)
    .showSuggestionAfterError(true);

  program.addCommand(createInstallCommand());
  program.addCommand(createCapabilitiesCommand());
  program.addCommand(createChecksCommand());
  program.addCommand(createDuplicationCommand());
  program.addCommand(createMetricsCommand());
  program.addCommand(createReportCommand());
  program.addCommand(createIndexCommand());
  program.addCommand(createHealthCommand());
  program.addCommand(createSitemapCommand());
  program.addCommand(createPacksCommand());
  program.addCommand(createComplianceCommand());
  program.addCommand(createDashboardCommand());
  program.addCommand(createDoctorCommand());
  program.addCommand(createPluginCommand());
  program.addCommand(createEvidenceCommand());
  program.addCommand(createFeatureCommand());
  program.addCommand(createAuditCommand());
  program.addCommand(createGraphCommand(), { hidden: true });
  program.addCommand(createModuleDecisionsCommand());
  program.addCommand(createModuleEventsCommand());
  program.addCommand(createModuleHealthCommand());
  program.addCommand(createModuleMapCommand());
  program.addCommand(createOnboardCommand());
  program.addCommand(createOnboardingCommand());
  program.addCommand(createReviewRunCommand('security'));
  program.addCommand(createReviewRunCommand('design'));
  program.addCommand(createNewProjectCommand());
  program.addCommand(createSetupCommand());
  program.addCommand(createJoinCommand());
  program.addCommand(createEnableCommand());
  program.addCommand(createDisableCommand());
  program.addCommand(createRefreshCommand());
  program.addCommand(createRulesCommand());
  program.addCommand(createRagCommand());
  program.addCommand(createRagEvidenceCommand());
  program.addCommand(createUpdateCommand());
  program.addCommand(createPatternsCommand());
  program.addCommand(createPlanCommand());
  program.addCommand(createPreflightCommand());
  program.addCommand(createSpecCommand());
  program.addCommand(createReviewCommand());
  program.addCommand(createStageCommand());
  program.addCommand(createLaneCommand());
  program.addCommand(createVisualEvidenceCommand());
  program.addCommand(createResumeCommand());
  program.addCommand(createPruneCommand());
  program.addCommand(createEstimateCommand());
  program.addCommand(createRouteCommand());
  program.addCommand(createDecisionCommand());
  program.addCommand(createConfigCommand());
  program.addCommand(createIntakeCommand());
  program.addCommand(createDeliveryCommand());
  program.addCommand(createGitWorkflowCommand());
  program.addCommand(createDeliveryLinkCommand());
  program.addCommand(createDiscoveryCommand());
  program.addCommand(createStatusCommand());
  program.addCommand(createDebtCommand());
  program.addCommand(createHookCommand());
  program.addCommand(createManagedSettingsCommand());
  program.addCommand(createFixCommand());
  program.addCommand(createHldCommand());
  program.addCommand(createSkillCommand());
  program.addCommand(createAgentCommand());

  program.hook('preAction', (_program, actionCommand) => {
    const opts = actionCommand.opts<{ projectRoot?: string }>();
    warnLegacyTeamConfig(opts.projectRoot ?? process.cwd());
  });

  program.hook('postAction', (_program, actionCommand) => {
    const commandPath = commandPathOf(actionCommand);
    if (!isHudRefreshVerb(commandPath)) return;
    const opts = actionCommand.opts<{ projectRoot?: string; session?: string }>();
    refreshHudSnapshot(
      opts.projectRoot ?? process.cwd(),
      opts.session ?? process.env.SE_SESSION ?? process.env.CLAUDE_SESSION_ID ?? null,
      `cli:${commandPath}`,
    );
  });

  return program;
}

export function warnLegacyTeamConfig(projectRoot: string): void {
  try {
    for (const line of legacyAfterWindowLines(projectRoot)) process.stderr.write(`${line}\n`);
  } catch {}
}

function commandPathOf(command: Command): string {
  const names: string[] = [];
  for (let current: Command | null = command; current?.parent; current = current.parent) {
    names.unshift(current.name());
  }
  return names.join(' ');
}

const COMPAT_OPTION_ALIASES: Record<string, Record<string, string>> = {
  onboard: {
    '--provider': '--providers',
  },
};

type ArgvNormalizationResult = {
  argv: string[];
  notices: string[];
};

export function normalizeCliArgv(program: Command, argv: string[]): ArgvNormalizationResult {
  if (argv.length <= 2) {
    return { argv, notices: [] };
  }

  const normalized = argv.slice(0, 2);
  const notices: string[] = [];
  const tokens = argv.slice(2);

  let current = program;
  let positionalCount = 0;
  let pendingValueOption:
    | {
        variadic: boolean;
      }
    | undefined;
  let passthrough = false;

  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]!;

    if (passthrough) {
      normalized.push(token);
      continue;
    }

    if (pendingValueOption) {
      if (looksLikeOption(token)) {
        pendingValueOption = undefined;
      } else {
        normalized.push(token);

        if (!pendingValueOption.variadic) {
          pendingValueOption = undefined;
        }

        continue;
      }
    }

    if (token === '--') {
      normalized.push(token);
      passthrough = true;
      pendingValueOption = undefined;
      continue;
    }

    const subcommand = findSubcommand(current, token);
    if (subcommand) {
      normalized.push(token);
      current = subcommand;
      positionalCount = 0;
      pendingValueOption = undefined;
      continue;
    }

    if (looksLikeOption(token)) {
      const resolved = resolveKnownOption(current, token);
      if (resolved) {
        normalized.push(resolved.token);

        if (resolved.notice) {
          notices.push(resolved.notice);
        }

        if (resolved.option.required || resolved.option.optional) {
          const inlineValue = extractInlineOptionValue(resolved.token);
          if (inlineValue === undefined) {
            pendingValueOption = { variadic: resolved.option.variadic };
          }
        }

        continue;
      }

      notices.push(
        `warning: ignoring unsupported option '${extractOptionName(token)}' for command '${getCommandPath(current)}'`,
      );

      if (shouldDiscardNextTokenAsUnknownValue(current, positionalCount, tokens[index + 1])) {
        index += 1;
      }

      continue;
    }

    normalized.push(token);
    positionalCount += 1;
  }

  return { argv: normalized, notices };
}

function resolveKnownOption(
  command: Command,
  token: string,
): { option: Command['options'][number]; token: string; notice?: string } | undefined {
  const originalName = extractOptionName(token);
  if (originalName === '--help' || originalName === '-h') {
    return {
      option: {
        long: '--help',
        short: '-h',
        required: false,
        optional: false,
        variadic: false,
      } as Command['options'][number],
      token,
    };
  }

  const path = getCommandPath(command);
  const alias = COMPAT_OPTION_ALIASES[path]?.[originalName];
  const resolvedToken = alias ? replaceOptionName(token, alias) : token;
  const resolvedName = extractOptionName(resolvedToken);
  const option = command.options.find((candidate) => {
    return candidate.long === resolvedName || candidate.short === resolvedName;
  });

  if (!option) {
    return undefined;
  }

  return {
    option,
    token: resolvedToken,
    notice: alias
      ? `warning: treating '${originalName}' as '${resolvedName}' for command '${path}'`
      : undefined,
  };
}

function getCommandPath(command: Command): string {
  const path: string[] = [];
  let current: Command | null = command;

  while (current) {
    if (current.parent) {
      path.unshift(current.name());
    }
    current = current.parent ?? null;
  }

  return path.join(' ');
}

function findSubcommand(command: Command, token: string): Command | undefined {
  return command.commands.find((candidate) => {
    return candidate.name() === token || candidate.aliases().includes(token);
  });
}

function looksLikeOption(token: string): boolean {
  return token.startsWith('-') && token !== '-';
}

function extractOptionName(token: string): string {
  const separatorIndex = token.indexOf('=');
  return separatorIndex === -1 ? token : token.slice(0, separatorIndex);
}

function extractInlineOptionValue(token: string): string | undefined {
  const separatorIndex = token.indexOf('=');
  return separatorIndex === -1 ? undefined : token.slice(separatorIndex + 1);
}

function replaceOptionName(token: string, nextName: string): string {
  const inlineValue = extractInlineOptionValue(token);
  return inlineValue === undefined ? nextName : `${nextName}=${inlineValue}`;
}

function shouldDiscardNextTokenAsUnknownValue(
  command: Command,
  positionalCount: number,
  nextToken: string | undefined,
): boolean {
  if (nextToken === undefined || looksLikeOption(nextToken) || findSubcommand(command, nextToken)) {
    return false;
  }

  return !commandExpectsMoreArguments(command, positionalCount);
}

function commandExpectsMoreArguments(command: Command, positionalCount: number): boolean {
  const registeredArguments = command.registeredArguments;
  if (registeredArguments.length === 0) {
    return false;
  }

  return registeredArguments.some((argument, index) => {
    return argument.variadic || index >= positionalCount;
  });
}
