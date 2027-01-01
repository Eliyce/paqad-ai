# Codex CLI (AGENTS.md) — API View

> Module: **Adapter Onboarding (LLM platform entry files)** (`adapter-onboarding`) · Layer: `cli-commands` · Feature slug: `codex-cli`

Internal TypeScript class only. No CLI verb of its own: `paqad-ai onboard`, `join` and `update` call it through `AdapterFactory.create('codex-cli')`.

## `src/adapters/codex/codex-adapter.ts`

```ts
export class CodexCliAdapter extends BaseAdapter {
  readonly type: 'codex-cli';
  generateConfig(context: AdapterContext): Promise<GeneratedFile[]>;
}
```

`generateConfig` returns the base entry file (`AGENTS.md`) plus `.codex/hooks.json`, the file Codex runs hooks from. That file wires the full paqad hook chain, including SubagentStart (which hands each stage agent its stage brief) and the guard that stops a stage agent writing files through Bash. Older paqad hook files in `.codex/` are removed. An update run with the hidden `--codex-plugin` option (the OpenAI plugin's background update) does not write `.codex/hooks.json`.

The rest of the surface comes from `BaseAdapter` (`src/adapters/adapter.interface.ts`):

| Method | Codex path |
| --- | --- |
| `getConfigPath()` | `AGENTS.md` |
| `generateSkills(skills)` | `.codex/skills/` |
| `generateAgents(agents)` | `.codex/agents/`, all 17 paqad agents, the 5 onboarding agents and the choice finder included |
| `installHooks(hooks)` | `.codex/settings.hooks.json` |
| `getMcpPath()` | `.codex/mcp.json`, read only, used by the doctor MCP check |
| `installMcp(mcpConfigs, profile)` | returns nothing |
| `configureCaching(profile)` | `.codex/cache.json` |
| `configureMemory(profile)` | `.codex/memory.json` |

## Plugin route

Developers who install paqad as a Codex plugin get the same hooks and agents from the OpenAI plugin instead of this adapter. See `docs/modules/claude-plugin/index/summary.md`.

## MCP

paqad never writes a tool's MCP config file. `getMcpPath()` returns `.codex/mcp.json` so `paqad-ai doctor` can list the servers found there next to the recommended ones.
