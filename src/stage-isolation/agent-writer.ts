import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { STATED_TURN_LIMIT } from '@/authoring/lint/fields.js';
import {
  AGENT_HOST_TARGETS,
  renderAgentTemplate,
  type AgentHostTarget,
} from '@/authoring/package/agent-render.js';
import { resolveStageAgentSettings, type StageAgentSetting } from '@/core/framework-config.js';
import { toPosixPath } from '@/core/path-utils.js';
import {
  ONBOARDING_AGENTS,
  buildOnboardingAgentBody,
  type OnboardingAgentDef,
} from '@/onboarding/journey/agents.js';

import {
  HIGH_TABLE_AGENTS,
  MANDATORY_STAGE_AGENTS,
  buildHighTableAgentBody,
  buildStageAgentBody,
  type HighTableAgentDef,
  type StageAgentDef,
} from './stage-agents.js';
import { recipeNameForStage } from './recipes.js';
import {
  agentPrefix,
  DEFAULT_AGENT_PREFIX,
  DEFAULT_DISPLAY_NAME,
  DEFAULT_NAMESPACE,
  displayName,
  pluginNamespace,
} from '@/bundle/config.js';

type HostTarget = AgentHostTarget;

export const STAGE_AGENT_HOSTS: readonly HostTarget[] = AGENT_HOST_TARGETS;

export interface WriteStageAgentsOptions {
  homeDir?: string;
  pluginInstalled?: boolean;
}

export const STAGE_AGENT_MARKER =
  '<!-- paqad-ai managed agent: paqad rewrites this file, so edits here are lost -->';

export function withManagedMarker(content: string): string {
  const close = content.startsWith('---\n') ? content.indexOf('\n---\n', 4) : -1;
  if (close < 0) return `${STAGE_AGENT_MARKER}\n${content}`;
  const end = close + '\n---\n'.length;
  return `${content.slice(0, end)}${STAGE_AGENT_MARKER}\n${content.slice(end)}`;
}

const CLAUDE_CODE_ADAPTER = 'claude-code';

function agentContext(
  def: StageAgentDef,
  setting: StageAgentSetting,
  adapter: string,
): Record<string, unknown> {
  return {
    agentName: def.agentName,
    description: def.description,
    tools: def.claudeTools,
    maxTurns: def.maxTurns,
    model: setting.model,
    effort: setting.effort === 'inherit' ? undefined : setting.effort,
    omitClaudeMd: adapter === CLAUDE_CODE_ADAPTER,
    body: buildStageAgentBody(def, adapter),
    recipe: recipeNameForStage(def.ledgerStage),
  };
}

function highTableAgentContext(def: HighTableAgentDef): Record<string, unknown> {
  return {
    agentName: def.agentName,
    description: def.description,
    tools: def.claudeTools,
    maxTurns: def.maxTurns,
    model: 'inherit',
    effort: def.effort,
    body: buildHighTableAgentBody(def),
  };
}

function onboardingAgentContext(def: OnboardingAgentDef): Record<string, unknown> {
  return {
    agentName: def.agentName,
    description: def.description,
    tools: def.claudeTools,
    maxTurns: def.maxTurns,
    model: 'inherit',
    effort: def.effort,
    body: buildOnboardingAgentBody(def),
  };
}

const CODEX_ADAPTER = 'codex-cli';

const ONBOARDING_AGENT_ADAPTERS: ReadonlySet<string> = new Set([
  CLAUDE_CODE_ADAPTER,
  CODEX_ADAPTER,
]);

export interface RenderStageAgentOptions {
  paqadCommand?: string;
  /** The project's names; absent for the shipped plugin copy, which keeps paqad's own. */
  branding?: AgentBranding;
}

export interface AgentBranding {
  displayName: string;
  agentPrefix: string;
  namespace: string;
}

export const DEFAULT_AGENT_BRANDING: AgentBranding = Object.freeze({
  displayName: DEFAULT_DISPLAY_NAME,
  agentPrefix: DEFAULT_AGENT_PREFIX,
  namespace: DEFAULT_NAMESPACE,
});

/** The names a project's generated agents carry, from its bundle.yaml (NAME-1, AGT-1). */
export function agentBranding(projectRoot: string): AgentBranding {
  return {
    displayName: displayName(projectRoot),
    agentPrefix: agentPrefix(projectRoot),
    namespace: pluginNamespace(projectRoot),
  };
}

function isDefaultBranding(branding: AgentBranding | undefined): boolean {
  return (
    branding === undefined ||
    (branding.displayName === DEFAULT_DISPLAY_NAME &&
      branding.agentPrefix === DEFAULT_AGENT_PREFIX &&
      branding.namespace === DEFAULT_NAMESPACE)
  );
}

const DEFAULT_NAME_WORD = new RegExp(`(?<![./\\w$-])${DEFAULT_DISPLAY_NAME}(?![\\w@:-])`, 'g');
const DEFAULT_NAMESPACE_REF = new RegExp(`(?<![./\\w$-])${DEFAULT_NAMESPACE}:(?=[a-z])`, 'g');
const DEFAULT_PREFIX_REF = new RegExp(
  `(?<![./\\w$-])${DEFAULT_AGENT_PREFIX}(?!ai\\b)(?=[a-z])`,
  'g',
);

/** Rewrites generated agent text for a project's names. Paths, the command name and PAQAD_ stay. */
export function brandAgentText(text: string, branding: AgentBranding | undefined): string {
  if (branding === undefined || isDefaultBranding(branding)) return text;
  return (
    text
      // Function replacers keep a dollar sign in a name literal.
      .replace(DEFAULT_NAMESPACE_REF, () => `${branding.namespace}:`)
      .replace(DEFAULT_PREFIX_REF, () => branding.agentPrefix)
      .replace(DEFAULT_NAME_WORD, () => branding.displayName)
  );
}

export function brandAgentFileName(name: string, branding: AgentBranding | undefined): string {
  if (branding === undefined || !name.startsWith(DEFAULT_AGENT_PREFIX)) return name;
  return `${branding.agentPrefix}${name.slice(DEFAULT_AGENT_PREFIX.length)}`;
}

export function tomlMultilineSafe(value: string): string {
  return value.replaceAll('\\', '\\\\').replaceAll('"""', '""\\"');
}

function allAgentContexts(
  adapter: string,
  settings: Record<string, StageAgentSetting> = resolveStageAgentSettings(),
  options: RenderStageAgentOptions = {},
): { agentName: string; context: Record<string, unknown> }[] {
  const paqadCommand =
    adapter === CODEX_ADAPTER && options.paqadCommand !== undefined
      ? tomlMultilineSafe(options.paqadCommand)
      : undefined;
  const withCommand = (context: Record<string, unknown>): Record<string, unknown> =>
    paqadCommand === undefined ? context : { ...context, paqadCommand };
  return [
    ...MANDATORY_STAGE_AGENTS.map((def) => ({
      agentName: def.agentName,
      context: withCommand(agentContext(def, settings[def.ledgerStage]!, adapter)),
    })),
    ...HIGH_TABLE_AGENTS.map((def) => ({
      agentName: def.agentName,
      context: withCommand(highTableAgentContext(def)),
    })),
    ...(ONBOARDING_AGENT_ADAPTERS.has(adapter) ? ONBOARDING_AGENTS : []).map((def) => ({
      agentName: def.agentName,
      context: withCommand(onboardingAgentContext(def)),
    })),
  ];
}

function withTurnLimit(
  host: HostTarget,
  context: Record<string, unknown>,
): Record<string, unknown> {
  if (host.extension !== 'toml') return context;
  const { maxTurns, body } = context;
  if (typeof maxTurns !== 'number') return context;
  if (typeof body === 'string' && STATED_TURN_LIMIT.test(body)) return context;
  return { ...context, turnLimit: maxTurns };
}

function renderHostAgents(
  host: HostTarget,
  settings?: Record<string, StageAgentSetting>,
  options: RenderStageAgentOptions = {},
): { name: string; content: string }[] {
  return allAgentContexts(host.adapter, settings, options).map(({ agentName, context }) => ({
    name: brandAgentFileName(`${agentName}.${host.extension}`, options.branding),
    content: brandAgentText(
      renderAgentTemplate(host, withTurnLimit(host, context)),
      options.branding,
    ),
  }));
}

export function renderStageAgentFiles(
  adapter: string,
  settings?: Record<string, StageAgentSetting>,
  options: RenderStageAgentOptions = {},
): { name: string; content: string }[] {
  const host = STAGE_AGENT_HOSTS.find((candidate) => candidate.adapter === adapter);
  if (!host) {
    throw new Error(`no stage-agent host configured for "${adapter}"`);
  }
  return renderHostAgents(host, settings, options);
}

export function writeStageAgents(options: WriteStageAgentsOptions = {}): string[] {
  const home = options.homeDir ?? homedir();
  const written: string[] = [];
  for (const host of STAGE_AGENT_HOSTS) {
    const claude = host.adapter === CLAUDE_CODE_ADAPTER;
    if (claude && options.pluginInstalled === true) continue;
    const dir = join(home, host.agentsSubdir);
    mkdirSync(dir, { recursive: true });
    for (const { name, content } of renderHostAgents(host)) {
      const filePath = join(dir, name);
      writeFileSync(filePath, claude ? withManagedMarker(content) : content, 'utf8');
      written.push(toPosixPath(filePath));
    }
  }
  return written;
}

export function renderClaudePluginStageAgents(): { name: string; content: string }[] {
  return renderStageAgentFiles(CLAUDE_CODE_ADAPTER);
}

export function writeClaudePluginStageAgents(destDir: string): string[] {
  mkdirSync(destDir, { recursive: true });
  const written: string[] = [];
  for (const { name, content } of renderClaudePluginStageAgents()) {
    const filePath = join(destDir, name);
    writeFileSync(filePath, content, 'utf8');
    written.push(toPosixPath(filePath));
  }
  return written;
}

export const AGENT_MIRROR_DIRS = ['.claude/agents', 'runtime/claude-plugin/agents'] as const;

export function agentMirrorDrift(root: string): string[] {
  const drift: string[] = [];
  for (const dir of AGENT_MIRROR_DIRS) {
    const managed = dir === '.claude/agents';
    for (const { name, content } of renderClaudePluginStageAgents()) {
      const path = join(root, dir, name);
      if (!existsSync(path)) {
        if (!managed) drift.push(`${dir}/${name}`);
        continue;
      }
      const expected = managed ? withManagedMarker(content) : content;
      if (readFileSync(path, 'utf8') !== expected) drift.push(`${dir}/${name}`);
    }
  }
  return drift;
}
