import { describe, expect, it } from 'vitest';

import {
  PAQAD_SUBAGENT_START_MATCHER,
  buildCodexPluginHookChain,
} from '@/adapters/shared/paqad-hooks.js';
import {
  buildOpenAIPluginHooksConfig,
  serializeOpenAIPluginHooksJson,
} from '@/plugin/manifest-build.js';

type Hooks = Record<
  string,
  Array<{ matcher?: string; hooks: Array<{ command: string; commandWindows?: string }> }>
>;

describe('#924 the Codex plugin hooks file', () => {
  const hooks = (buildOpenAIPluginHooksConfig() as { hooks: Hooks }).hooks;
  const entries = Object.values(hooks).flatMap((groups) => groups.flatMap((group) => group.hooks));

  it('AC-5 NFR-1: matches the golden snapshot', () => {
    expect(serializeOpenAIPluginHooksJson()).toMatchSnapshot();
  });

  it('AC-5 FR-10: keeps ${PLUGIN_ROOT} inside double quotes and gives every entry a %PLUGIN_ROOT% commandWindows', () => {
    expect(entries.length).toBeGreaterThan(10);
    for (const entry of entries) {
      expect(entry.command).toMatch(/^node "\$\{PLUGIN_ROOT\}\/runtime\/hooks\/[a-z-]+\.mjs"/);
      expect(entry.commandWindows).toBe(
        entry.command.replaceAll('${PLUGIN_ROOT}', '%PLUGIN_ROOT%'),
      );
      expect(entry.commandWindows).toMatch(/^node "%PLUGIN_ROOT%\/runtime\/hooks\/[a-z-]+\.mjs"/);
    }
  });

  it('AC-5 FR-8: starts with the plugin session start, wires apply_patch, Bash and SubagentStart, and writes no onFailure', () => {
    expect(hooks.SessionStart![0]!.hooks[0]!.command).toBe(
      'node "${PLUGIN_ROOT}/runtime/hooks/plugin-session-start.mjs" codex-cli',
    );
    expect(JSON.stringify(hooks)).not.toContain('silent-update.mjs');
    expect(JSON.stringify(hooks)).not.toContain('onFailure');
    const pre = hooks.PreToolUse!;
    expect(pre.filter((group) => group.matcher === '^apply_patch$')).toHaveLength(4);
    expect(pre.find((group) => group.matcher === 'Bash')?.hooks[0]?.command).toBe(
      'node "${PLUGIN_ROOT}/runtime/hooks/stage-agent-write-guard.mjs" codex-cli',
    );
    expect(hooks.SubagentStart![0]!.matcher).toBe(PAQAD_SUBAGENT_START_MATCHER);
    expect(entries.some((entry) => / codex-cli$/.test(entry.command))).toBe(true);
    expect(buildCodexPluginHookChain().every((hook) => hook.onFailure === undefined)).toBe(true);
  });
});
