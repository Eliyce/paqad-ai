import { displayName, managedVersion } from '@/bundle/config.js';
import { join, relative } from 'node:path';

import { Command } from 'commander';

import { PATHS } from '@/core/constants/paths.js';
import { commitTeamFilesNote } from '@/adapters/claude/team-setup.js';
import {
  CLAUDE_SETTINGS_FILE,
  rewriteTeamMarketplaceKeys,
} from '@/adapters/claude/team-settings.js';
import { setTeamConfigValue } from '@/core/team-config.js';
import { migrateTeamConfig } from '@/core/team-config-migrate.js';
import { buildConfigShow, renderConfigShow } from './config-show.js';
import {
  FRAMEWORK_CONFIG_SPECS,
  readConfigsDir,
  readDotConfig,
  STAGE_SETTING_STAGES,
} from '@/core/framework-config.js';
import { resolveRuleComplianceMode } from '@/kernel/capability.js';
import { resolveStagesMode } from '@/stage-evidence/mode.js';
import { resolveBundleCompletenessMode } from '@/verification/repository/bundle-completeness-mode.js';
import { resolveVisualEvidenceMode } from '@/verification/repository/visual-evidence-mode.js';
import { resolveChecksFlakyMode } from '@/checks/flaky-mode.js';
import { resolveMutationMode } from '@/mutation/mode.js';

const NOTHING = 'NOTHING';

export const KNOB_CONSUMERS: Record<string, string> = {
  paqad_enable: 'enablement gate (bootstrap + every hook)',
  auto_update: 'silent background update',
  minimum_version: 'silent update (version floor)',
  version_check_interval_hours: 'background version check',
  enterprise: 'enterprise policy (ledger/receipt master switch)',
  enterprise_evidence_ledger: 'evidence ledger writer',
  enterprise_ai_bom: 'AI-BOM projector',
  enterprise_compliance_citations: 'compliance-citation resolver',
  spec_only_mode: 'onboarding orchestrator (planning)',
  market_research: 'market-research agent (planning)',
  design_research: 'design-research agent (planning)',
  team_agents: 'full-lane team routing',
  analytics_instrumentation: 'analytics gate + classifier',
  site_map: 'site-map engine + workflow',
  rules_discovery_private_packages: 'rules discovery (packages never researched on the web)',
  visual_evidence: 'visual-evidence capture (frontend trigger + gate + CLI)',
  visual_evidence_mode: 'visual-evidence gate (end-of-change enforcement)',
  lean_rules: 'context seam (rule injection)',
  rag_enabled: 'context seam / retrieval',
  rag_embedding_provider: 'RAG embedding provider',
  rag_embedding_model: 'RAG embedding model',
  rag_similarity_threshold: 'RAG hybrid scoring',
  rag_top_n: 'RAG retrieval depth',
  rag_max_file_size: 'RAG index build',
  rag_base_branch: 'branch-aware RAG index',
  existing_surface_tokens: 'existing-surface planning digest',
  model_default: 'model selection (skills/model-selector)',
  model_reasoning: 'model routing (budget optimizer)',
  model_fast: 'model routing (budget optimizer)',
  decisions_ask_threshold: 'askThresholdForProject (decision resolver)',
  auto_decisions: 'autoDecisionsEnabled (auto decision eligibility)',
  stages_mode: 'stages capability gate (pre-code block)',
  rule_compliance: 'rule-scripts capability gate',
  rule_gate_pre_edit: 'rule-scripts capability gate (scripts run before an edit)',
  rule_gate_concurrency: 'rule-scripts capability gate (scripts run at once)',
  rule_gate_budget_ms: 'rule-scripts capability gate (pre-edit time budget)',
  analytics_strictness: 'analytics AC-track gate',
  mutation_mode: 'mutation-testing gate (ci-backstop and git-backstop only)',
  bundle_completeness: 'bundle-completeness gate (end-of-change)',
  evidence_existence_gate:
    'evidence-existence gate (deprecated; runs only when bundle_completeness=off)',
  spec_pipeline_enabled: 'spec pipeline (spec pipeline command)',
  spec_pipeline_clarification: 'spec pipeline (question-round gate)',
  spec_pipeline_final_review: 'spec pipeline (finish gate)',
  spec_pipeline_token_ceiling: 'spec pipeline (per-run token ceiling)',
  spec_pipeline_experts_enabled: 'spec pipeline (expert roster, the High Table)',
  spec_pipeline_adoption: 'spec freeze (strict adoption) + bundle-completeness gate',
  spec_pipeline_standing_experts: 'spec pipeline (standing experts at every spec)',
  spec_pipeline_experts_lanes: 'spec pipeline (lanes where the standing experts sit)',
  stage_isolation_lanes: 'stage isolation (bundle-completeness gate + HUD isolation flag)',
  checks_parallel: 'checks stage (scheduler + parallel test plan)',
  checks_max_processes: 'checks stage (parallel process cap)',
  checks_flaky_under_parallel: 'checks isolated-re-run verdict (pass-alone policy)',
  skill_orchestrator_enabled:
    'skill orchestrator (High Table seat, lane raise, skill pipeline, completion check)',
  authoring_trigger_threshold: 'skill pipeline S6 trigger gate (validation pass rate)',
  authoring_trigger_min_runs: 'skill pipeline S6 trigger gate (fires per query)',
  skill_eval_min_gain_points: 'skill pipeline S5 eval gate (gain over baseline)',
  skill_eval_max_token_multiple: 'skill pipeline S5 eval gate (token budget)',
  authoring_runs_per_arm: 'skill pipeline S5 eval plan (runs per arm)',
  authoring_max_iterations: 'skill pipeline S5 revision loop (iteration cap)',
  authoring_fact_max_age_days: 'skill drift + skill release (fact freshness)',
  authoring_collision_jaccard: 'skill overlap check (collision threshold)',
  authoring_description_budget_chars: 'skill overlap check (catalog description budget)',
  skill_body_max_tokens: 'skill lint SK-008 (body token limit)',
  authoring_tool_result_max_tokens: 'skill pipeline S5 analyst (oversize tool results)',
  authoring_cache_hit_min: 'skill pipeline S5 analyst (cache-hit defect)',
  authoring_regression_tolerance: 'skill pipeline S5 improve-mode gate + S8 regression gate',
  authoring_dark_window_days: 'skill catalog (dark skills) + activation log bound',
  authoring_batch_mode: 'skill pipeline S6 trigger plan (batch sweep)',
  authoring_run_max_cost_usd: 'skill pipeline S5/S6 plans (--max-cost-usd spend cap)',
  authoring_otel_endpoint: 'skill pipeline usage reader (OpenTelemetry source)',
  agent_orchestrator_enabled:
    'agent orchestrator (High Table seat, lane raise, agent pipeline, completion check)',
  agent_pass_k_threshold: 'agent pipeline S5 eval gate (pass^3 threshold)',
  agent_stage_pass_k_threshold: 'agent pipeline S5 eval gate (pass^3 threshold for stage agents)',
  agent_delegation_threshold: 'agent pipeline S6 delegation gate (validation pass rate)',
  agent_description_max_tokens: 'agent lint AG-003 (description token limit)',
  agent_report_max_tokens: 'agent pipeline S5 grader (report length limit)',
  agent_prompt_max_tokens: 'agent lint AG-014 (body token limit)',
  agent_max_tools: 'agent lint AG-018 (tool count limit)',
  agent_max_cost_multiple: 'agent pipeline S5 eval gate (cost budget)',
  agent_catalog_description_max_tokens: 'agent lint AG-004 (catalog description budget)',
  agent_memory_max_lines: 'agent lint AG-010 + agent memory-consolidate (memory size)',
  team_bootstrap_enabled: 'resolveTeamBootstrapEnabled (team setup) + team launcher',
  feature_report: 'featureReportEnabled (feature report)',
  metrics_enabled: 'runRepositoryVerification (change metrics)',
  hud_view: 'isHudViewOff (plugin HUD band)',
  hud_chime: 'isChimeOn (plugin HUD chime)',
  housekeeping_enabled: 'resolveHousekeepingSettings (session-start housekeeping)',
  housekeeping_session_keep_days: 'resolveHousekeepingSettings (housekeeping and prune)',
  housekeeping_ledger_keep_days: 'resolveHousekeepingSettings (housekeeping and prune)',
  housekeeping_ledger_keep_changes: 'resolveHousekeepingSettings (housekeeping and prune)',
  plugin_migration: 'resolvePluginMigrationConfig (background move to the plugin)',
  claude_install_mode: 'resolvePluginMigrationConfig (how Claude Code installs paqad)',
  rag_relief_floor: 'RagService (RAG relief floor)',
  ...Object.fromEntries(
    STAGE_SETTING_STAGES.flatMap((stage) => [
      [`stage_effort_${stage}`, 'resolveStageAgentSettings (stage agent effort)'],
      [`stage_model_${stage}`, 'resolveStageAgentSettings (stage agent model)'],
    ]),
  ),
  duplication_mode: 'resolveDuplicationMode (duplication gate)',
  duplication_similarity_threshold: 'resolveDuplicationConfig (duplication gate)',
  duplication_min_lines: 'resolveDuplicationConfig (duplication gate)',
  decision_arm_mode: 'resolveDecisionArmMode (create-vs-reuse pause)',
  decision_arm_plan_threshold: 'resolveDecisionArmConfig (create-vs-reuse pause)',
  decision_arm_max_per_change: 'resolveDecisionArmConfig (create-vs-reuse pause)',
  ai_attribution: 'resolveAiAttributionMode (delivery attribution)',
  spec_grounding_budget_ms: 'readPipelineConfig (spec pipeline grounding budget)',
};

export function settingsWithoutConsumer(
  specs: ReadonlyArray<{ key: string }> = FRAMEWORK_CONFIG_SPECS,
): string[] {
  return specs.map((spec) => spec.key).filter((key) => KNOB_CONSUMERS[key] === undefined);
}

interface EffectiveKnob {
  key: string;
  value: string;
  surface: string;
  consumed_by: string;
}

export function resolveEffectiveConfig(
  projectRoot: string,
  env: NodeJS.ProcessEnv = process.env,
): EffectiveKnob[] {
  const localMap = readDotConfig(projectRoot);
  const team = readConfigsDir(projectRoot);
  const teamMap = team.merged;

  return FRAMEWORK_CONFIG_SPECS.map((spec) => {
    const envVal = env[spec.env];
    let value: string;
    let surface: string;
    if (envVal !== undefined && envVal.trim() !== '') {
      value = envVal;
      surface = `env:${spec.env}`;
    } else if (localMap.has(spec.key)) {
      value = localMap.get(spec.key) ?? '';
      surface = 'local .paqad/.config';
    } else if (teamMap.has(spec.key)) {
      value = teamMap.get(spec.key) ?? '';
      surface = `team configs/${relative(join(projectRoot, PATHS.PROJECT_CONFIGS_DIR), team.sources.get(spec.key)!)}`;
    } else {
      value = spec.default === undefined ? '(unset)' : String(spec.default);
      surface = 'default';
    }

    if (spec.key === 'rule_compliance') {
      value = resolveRuleComplianceMode(projectRoot, env);
      surface = `${surface} → floored`;
    } else if (spec.key === 'stages_mode') {
      value = resolveStagesMode(projectRoot, env);
      surface = `${surface} → floored`;
    } else if (spec.key === 'bundle_completeness') {
      value = resolveBundleCompletenessMode(projectRoot, env);
      surface = `${surface} → floored`;
    } else if (spec.key === 'visual_evidence_mode') {
      value = resolveVisualEvidenceMode(projectRoot, env);
      surface = `${surface} → floored`;
    } else if (spec.key === 'checks_flaky_under_parallel') {
      value = resolveChecksFlakyMode(projectRoot, env);
      surface = `${surface} → floored`;
    } else if (spec.key === 'mutation_mode') {
      value = resolveMutationMode(projectRoot, env);
      surface = `${surface} → floored`;
    }

    return { key: spec.key, value, surface, consumed_by: KNOB_CONSUMERS[spec.key] ?? NOTHING };
  });
}

const SETTABLE_KEYS: Record<string, 'auto_update' | 'minimum_version'> = {
  auto_update: 'auto_update',
  'updates.automatic': 'auto_update',
  minimum_version: 'minimum_version',
  'updates.minimum_version': 'minimum_version',
};

const BOOLEAN_VALUE = /^(true|false|1|0|yes|no|on|off)$/iu;
const PIN_VALUE = /^(latest|v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/u;

export interface ConfigSetResult {
  lines: string[];
  error?: string;
}

/** config set, plus the VER-2 warning when bundle.yaml manages the version. */
export function setUpdateSetting(
  projectRoot: string,
  rawKey: string,
  rawValue: string,
  env: NodeJS.ProcessEnv = process.env,
): ConfigSetResult {
  const result = setUpdateSettingUnmanaged(projectRoot, rawKey, rawValue, env);
  const managed = managedVersion(projectRoot);
  if (managed === undefined || SETTABLE_KEYS[rawKey] !== 'minimum_version') return result;
  const name = displayName(projectRoot);
  return {
    ...result,
    lines: [
      `Warning: ${name} manages this version (${managed}); the next session start resets updates.minimum_version to it.`,
      ...result.lines,
    ],
  };
}

function setUpdateSettingUnmanaged(
  projectRoot: string,
  rawKey: string,
  rawValue: string,
  env: NodeJS.ProcessEnv = process.env,
): ConfigSetResult {
  const key = SETTABLE_KEYS[rawKey];
  if (key === undefined) {
    return {
      lines: [],
      error: `config set changes only updates.automatic (auto_update) and updates.minimum_version (minimum_version), not ${rawKey}.`,
    };
  }
  const value = rawValue.trim();
  const valid = key === 'auto_update' ? BOOLEAN_VALUE.test(value) : PIN_VALUE.test(value);
  if (!valid) {
    return {
      lines: [],
      error:
        key === 'auto_update'
          ? `${rawKey} takes true or false, not ${rawValue}.`
          : `${rawKey} takes an exact version such as 1.2.3, or latest, not ${rawValue}.`,
    };
  }
  let written: string;
  try {
    written = setTeamConfigValue(projectRoot, key, value.replace(/^v/u, ''));
  } catch (error) {
    return { lines: [], error: error instanceof Error ? error.message : String(error) };
  }
  const changed = [relative(projectRoot, written).replace(/\\/gu, '/')];
  if (rewriteTeamMarketplaceKeys(projectRoot, env)) changed.push(CLAUDE_SETTINGS_FILE);
  return { lines: [`Set ${rawKey} to ${value}.`, commitTeamFilesNote(changed)] };
}

export function createConfigCommand(): Command {
  const command = new Command('config').description('Inspect the framework configuration');

  command
    .command('effective')
    .description(
      'Print, per knob, the value that actually binds, its source surface, and the gate ' +
        'that consumes it (consumed by: NOTHING flags a placebo). Read-only.',
    )
    .option('--project-root <path>', 'Project root', process.cwd())
    .option('--json', 'emit machine-readable JSON')
    .action((options: { projectRoot: string; json?: boolean }) => {
      const knobs = resolveEffectiveConfig(options.projectRoot);
      if (options.json) {
        console.log(JSON.stringify({ knobs }, null, 2));
        return;
      }
      const keyWidth = Math.max(...knobs.map((knob) => knob.key.length));
      const valWidth = Math.max(...knobs.map((knob) => knob.value.length), 5);
      for (const knob of knobs) {
        console.log(
          `${knob.key.padEnd(keyWidth)}  ${knob.value.padEnd(valWidth)}  ` +
            `[${knob.surface}]  consumed by: ${knob.consumed_by}`,
        );
      }
      const placebos = knobs.filter((knob) => knob.consumed_by === NOTHING).length;
      console.log(
        `\n${knobs.length} knobs · ${placebos} with no consumer (placebo — no running code reads them).`,
      );
    });

  command
    .command('show')
    .description(
      'Print every setting: its YAML file and path, the value that applies, where it comes ' +
        'from, and whether it is the default. Read-only.',
    )
    .option('--project-root <path>', 'Project root', process.cwd())
    .option('--json', 'emit machine-readable JSON')
    .option('--changed', 'hide settings that equal the default')
    .action((options: { projectRoot: string; json?: boolean; changed?: boolean }) => {
      const result = buildConfigShow(options.projectRoot);
      if (options.json) {
        const settings = options.changed
          ? result.settings.filter((row) => !row.same_as_default)
          : result.settings;
        console.log(JSON.stringify({ settings, invalid: result.invalid }, null, 2));
        return;
      }
      console.log(renderConfigShow(result, options.changed === true));
    });

  command
    .command('set <key> <value>')
    .description(
      'Set the team update setting updates.automatic (auto_update) or updates.minimum_version ' +
        '(minimum_version) in paqad.yaml, and rewrite the paqad plugin keys in .claude/settings.json to match.',
    )
    .option('--project-root <path>', 'Project root', process.cwd())
    .action((key: string, value: string, options: { projectRoot: string }) => {
      const result = setUpdateSetting(options.projectRoot, key, value);
      for (const line of result.lines) console.log(line);
      if (result.error !== undefined) {
        console.error(result.error);
        process.exitCode = 1;
      }
    });

  command
    .command('migrate')
    .description(
      'Move the team settings from the old .paqad/configs/.config.* files and the old ' +
        'feature-development workflow file into the YAML files in .paqad/configs/.',
    )
    .option('--project-root <path>', 'Project root', process.cwd())
    .option('--dry-run', 'print what would move without writing anything')
    .action((options: { projectRoot: string; dryRun?: boolean }) => {
      const migration = migrateTeamConfig(options.projectRoot, { dryRun: options.dryRun === true });
      for (const line of migration.lines) console.log(line);
      if (migration.error !== undefined) process.exitCode = 1;
    });

  return command;
}
