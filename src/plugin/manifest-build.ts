import { mergeNativeHooks } from '@/adapters/shared/native-hook-config.js';
import { buildCodexPluginHookChain, buildPluginHookChain } from '@/adapters/shared/paqad-hooks.js';
import { renderClaudePluginStageAgents } from '@/stage-isolation/agent-writer.js';

export const PLUGIN_MOD_MODULES = ['./mod/register.tsx'] as const;

export const PLUGIN_MOD_TYPES = './runtime/claude-plugin/mod/types/index.d.ts';

export const PLUGIN_ICON = './assets/icon.png';

export const PLUGIN_DESCRIPTION =
  "Your team's rules, enforced at edit time, with evidence for every change.";

export function buildPluginHooksConfig(): Record<string, unknown> {
  return { ...mergeNativeHooks({}, buildPluginHookChain()), modules: [...PLUGIN_MOD_MODULES] };
}

export function serializePluginHooksJson(): string {
  return `${JSON.stringify(buildPluginHooksConfig(), null, 2)}\n`;
}

export function pluginAgentPaths(): string[] {
  return renderClaudePluginStageAgents().map(
    (agent) => `./runtime/claude-plugin/agents/${agent.name}`,
  );
}

export function buildPluginManifest(packageVersion: string): Record<string, unknown> {
  return {
    name: 'paqad',
    displayName: 'paqad',
    description: PLUGIN_DESCRIPTION,
    version: packageVersion,
    author: { name: 'Eliyce', email: 'hello@eliyce.com', url: 'https://eliyce.com' },
    homepage: 'https://paqad.ai',
    repository: 'https://github.com/Eliyce/paqad-claude-plugin',
    license: 'MIT',
    keywords: ['governance', 'code-review', 'evidence', 'rules', 'quality-gates', 'compliance'],
    icon: PLUGIN_ICON,
    documentationUrl: 'https://paqad.ai/docs/',
    supportUrl: 'https://paqad.ai/support/',
    privacyPolicyUrl: 'https://paqad.ai/privacy/',
    termsOfServiceUrl: 'https://paqad.ai/terms/',
    hooks: './runtime/claude-plugin/hooks.json',
    agents: pluginAgentPaths(),
    skills: './runtime/claude-plugin/skills',
    types: PLUGIN_MOD_TYPES,
    userConfig: {
      openai_api_key: {
        type: 'string',
        title: 'OpenAI API key',
        description:
          'Only needed if you set rag_embedding_provider=openai. Stored in your system credential store.',
        sensitive: true,
        required: false,
      },
      cohere_api_key: {
        type: 'string',
        title: 'Cohere API key',
        description:
          'Only needed if you turn on reranking with the cohere backend. Stored in your system credential store.',
        sensitive: true,
        required: false,
      },
      systems: {
        type: 'string',
        title: 'Systems',
        description:
          'Paste your systems JSON: each system name with the list of its Jira, Confluence, SharePoint, Google Drive and GitHub links.',
        sensitive: false,
        required: false,
      },
    },
  };
}

export function serializePluginManifest(packageVersion: string): string {
  return `${JSON.stringify(buildPluginManifest(packageVersion), null, 2)}\n`;
}

export const OPENAI_PLUGIN_HOOKS = './hooks/hooks.json';

export function buildOpenAIPluginHooksConfig(): Record<string, unknown> {
  return mergeNativeHooks({}, buildCodexPluginHookChain());
}

export function serializeOpenAIPluginHooksJson(): string {
  return `${JSON.stringify(buildOpenAIPluginHooksConfig(), null, 2)}\n`;
}

export const OPENAI_PLUGIN_SCHEMA = 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json';

export function buildOpenAIPluginManifest(packageVersion: string): Record<string, unknown> {
  return {
    $schema: OPENAI_PLUGIN_SCHEMA,
    name: 'paqad',
    version: packageVersion,
    description: PLUGIN_DESCRIPTION,
    extensions: {
      'com.openai': {
        hooks: OPENAI_PLUGIN_HOOKS,
        interface: {
          displayName: 'paqad',
          shortDescription: 'paqad for OpenAI Codex',
          websiteURL: 'https://paqad.ai',
        },
      },
    },
  };
}

export function serializeOpenAIPluginManifest(packageVersion: string): string {
  return `${JSON.stringify(buildOpenAIPluginManifest(packageVersion), null, 2)}\n`;
}

export { renderClaudePluginStageAgents };
