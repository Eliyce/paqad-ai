import { Command } from 'commander';

import { resolveRuleApplicabilityForChange } from '@/context/rule-context.js';
import { currentFeature } from '@/feature-evidence/stage-ledger.js';
import { hashRuleSources, writeRulesLoaded } from '@/feature-evidence/rules-loaded.js';
import { readLedgerSessionId, resolveSessionId } from '@/rag-ledger/session.js';
import { compileRuleScripts } from '@/rule-scripts/compile.js';
import { applyRuleOverride, recordEditOutcome } from '@/rule-scripts/override.js';

import { registerRulesDiscoveryCommands } from './rules-discovery.js';
import { currentDisplayName } from '@/bundle/current.js';

export function createRulesCommand(): Command {
  const command = new Command('rules').description('Manage the rules-as-scripts enforcement map');

  command
    .command('compile')
    .description('Generate or refresh rule-script-map.yml from the rule tree (arms the gate)')
    .option('--project-root <path>', 'Project root', process.cwd())
    .option('--silent', 'Suppress the machine-readable summary line', false)
    .action((options: { projectRoot: string; silent: boolean }) => {
      const result = compileRuleScripts(options.projectRoot);
      console.log(
        `**▸ ${currentDisplayName()}** · compiled the rule-script map — ${result.ruleCount} ` +
          `rule${result.ruleCount === 1 ? '' : 's'} listed, ${result.scriptedCount} ` +
          `script-enforced. The deterministic gate is armed.`,
      );
      if (!options.silent) {
        console.log(
          JSON.stringify({
            compiled: true,
            rules: result.ruleCount,
            scripted: result.scriptedCount,
          }),
        );
      }
    });

  command
    .command('load')
    .description(
      'Load the rules that apply to this change and record it: prints the ' +
        'applicable full rule text and writes rules-loaded.json into the active feature bundle',
    )
    .option('--project-root <path>', 'Project root', process.cwd())
    .option(
      '--session <id>',
      'Session id (defaults to SE_SESSION / CLAUDE_SESSION_ID, then the shared ledger-session cache)',
    )
    .option('--silent', 'Suppress the machine-readable summary line', false)
    .action(async (options: { projectRoot: string; session?: string; silent: boolean }) => {
      const sessionId = resolveSessionId(
        options.projectRoot,
        options.session ?? process.env.SE_SESSION ?? process.env.CLAUDE_SESSION_ID ?? null,
      );
      const applicability = await resolveRuleApplicabilityForChange(
        options.projectRoot,
        sessionId,
        {
          dirName: currentFeature(options.projectRoot, sessionId),
        },
      );

      if (!applicability.hasStore) {
        console.log(
          `**▸ ${currentDisplayName()}** · no compiled rules for this project — nothing to load. Run ` +
            '`paqad-ai rules compile` if you expected rules here.',
        );
        if (!options.silent) {
          console.log(JSON.stringify({ loaded: false, reason: 'no-compiled-rules' }));
        }
        return;
      }

      console.log(
        `## Rules loaded for this change — ${applicability.applicable.length} apply` +
          `\n\n${applicability.loadedRuleText}\n`,
      );

      const record = writeRulesLoaded(options.projectRoot, sessionId, {
        applicable: applicability.applicable,
        ruleTextHash: applicability.ruleTextHash,
        ruleSourceHashes: hashRuleSources(options.projectRoot, applicability.ruleSourcePaths),
        changedPaths: applicability.changedPaths,
      });

      if (!record) {
        console.log(
          `**▸ ${currentDisplayName()}** · loaded the applicable rules, but no feature is active so nothing was ` +
            'recorded — run `paqad-ai stage start planning` to open the change first.',
        );
        if (!options.silent) {
          console.log(
            JSON.stringify({ loaded: true, recorded: false, reason: 'no-active-feature' }),
          );
        }
        return;
      }

      const dirName = currentFeature(options.projectRoot, sessionId);
      console.log(
        `**▸ ${currentDisplayName()}** · loaded and recorded ${record.applicable_rules.length} applicable ` +
          `rule${record.applicable_rules.length === 1 ? '' : 's'} for this change.`,
      );
      if (!options.silent) {
        console.log(
          JSON.stringify({
            loaded: true,
            recorded: true,
            rules: record.applicable_rules.length,
            rule_text_hash: record.rule_text_hash,
            bundle: dirName,
          }),
        );
      }
    });

  command
    .command('override')
    .description(
      'Record a person allowing one edit past a rule-script stop, using the one-time token ' +
        'from that stop (refused for a stop enforced by managed settings). With --outcome, ' +
        'record once what happened to that allowed-once edit',
    )
    .requiredOption('--rule <id>', 'Rule id from the stop')
    .requiredOption('--file <path>', 'File named by the stop')
    .option('--token <token>', 'One-time token from the stop (required unless --outcome)')
    .option('--tool-use-id <id>', 'Tool call the stop was for')
    .option('--reason <text>', 'Why the person allowed it')
    .option(
      '--outcome <landed|refused|still-blocked>',
      'Record what happened to the allowed-once edit, once, after its override line',
    )
    .option('--project-root <path>', 'Project root', process.cwd())
    .option('--session <id>', 'Session id (defaults to SE_SESSION / CLAUDE_SESSION_ID)')
    .action((options: RuleOverrideOptions) => {
      const sessionHint =
        options.session ??
        process.env.SE_SESSION ??
        process.env.CLAUDE_SESSION_ID ??
        readLedgerSessionId(options.projectRoot);
      if (options.outcome !== undefined) {
        const recorded = recordEditOutcome({
          projectRoot: options.projectRoot,
          sessionHint,
          rule: options.rule,
          file: options.file,
          toolUseId: options.toolUseId,
          outcome: options.outcome,
        });
        if (!recorded.ok) {
          console.error(
            `**▸ ${currentDisplayName()}** · outcome not recorded: ${recorded.reason}.`,
          );
          process.exitCode = 1;
          return;
        }
        console.log(
          `**▸ ${currentDisplayName()}** · recorded that the allowed-once edit of ${recorded.row.file} ` +
            `${OUTCOME_WORDS[recorded.row.outcome]}.`,
        );
        console.log(
          JSON.stringify({ outcome_recorded: true, ...recorded.row, bundle: recorded.dirName }),
        );
        return;
      }
      const outcome = applyRuleOverride({
        projectRoot: options.projectRoot,
        sessionHint,
        rule: options.rule,
        file: options.file,
        token: options.token ?? '',
        toolUseId: options.toolUseId,
        reason: options.reason,
      });
      if (!outcome.ok) {
        console.error(`**▸ ${currentDisplayName()}** · override refused: ${outcome.reason}.`);
        process.exitCode = 1;
        return;
      }
      console.log(
        `**▸ ${currentDisplayName()}** · recorded a one-time override of ${outcome.row.rule} on ` +
          `${outcome.row.file} by a person. It shows on the receipt.`,
      );
      console.log(JSON.stringify({ overridden: true, ...outcome.row, bundle: outcome.dirName }));
    });

  registerRulesDiscoveryCommands(command);

  return command;
}

const OUTCOME_WORDS = {
  landed: 'landed',
  refused: 'was refused',
  'still-blocked': 'stayed blocked',
} as const;

interface RuleOverrideOptions {
  rule: string;
  file: string;
  token?: string;
  outcome?: string;
  toolUseId?: string;
  reason?: string;
  projectRoot: string;
  session?: string;
}
