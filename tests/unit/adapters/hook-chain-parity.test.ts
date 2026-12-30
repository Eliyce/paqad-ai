import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { mergeNativeHooks } from '@/adapters/shared/native-hook-config.js';
import {
  NATIVE_HOOK_EVENTS,
  PAQAD_LIVE_HOOKS,
  PLUGIN_RUNTIME_ROOT,
  PLUGIN_SESSION_START_HOOK,
  buildCodexPluginHookChain,
  buildHostHookChain,
  buildPluginHookChain,
  type RenderedHook,
} from '@/adapters/shared/paqad-hooks.js';

const HOME = '/pinned/home';
const env = { PAQAD_FRAMEWORK_HOME: HOME };

interface Comparable {
  nativeEvent: string;
  matcher: string | undefined;
  script: string;
  onFailure: 'block' | undefined;
  timeout: number | undefined;
}

function comparable(line: RenderedHook, prefix: string): Comparable {
  expect(line.command.includes(prefix)).toBe(true);
  return {
    nativeEvent: line.nativeEvent,
    matcher: line.matcher,
    script: line.command.replace(`${prefix}/hooks/`, ''),
    onFailure: line.onFailure,
    timeout: line.timeout,
  };
}

function hostChain(): Comparable[] {
  return buildHostHookChain('claude-code', env)
    .filter((line) => !line.command.includes('silent-update.mjs'))
    .map((line) => comparable(line, HOME));
}

function pluginChain(): Comparable[] {
  return buildPluginHookChain(env)
    .filter((line) => !line.command.includes(PLUGIN_SESSION_START_HOOK))
    .map((line) => comparable(line, PLUGIN_RUNTIME_ROOT));
}

describe('the plugin route and the npm route render the same hooks', () => {
  it('AC-62 and AC-35: has the same events, matchers, scripts and failure policy on both chains, apart from the prefix and the plugin-only entries', () => {
    expect(pluginChain().filter((line) => line.nativeEvent !== 'Interrupt')).toEqual(hostChain());
  });

  it('AC-14: the chains differ by exactly the plugin-only entries, and .claude/settings.json gets no Interrupt entry', () => {
    const pluginOnly = PAQAD_LIVE_HOOKS.filter((spec) => spec.pluginOnly === true);
    expect(pluginOnly.map((spec) => [spec.id, spec.event])).toEqual([
      ['interrupt-stop', 'interrupt'],
    ]);
    expect(pluginChain().slice(hostChain().length)).toEqual([
      {
        nativeEvent: 'Interrupt',
        matcher: 'user',
        script: 'node "usage-limit-stop.mjs"',
        onFailure: undefined,
        timeout: 10,
      },
    ]);
    const settings = mergeNativeHooks({}, buildHostHookChain('claude-code', env)) as {
      hooks: Record<string, unknown>;
    };
    expect(Object.keys(settings.hooks)).toContain('StopFailure');
    expect(Object.keys(settings.hooks)).not.toContain('Interrupt');
  });

  it('AC-13: the committed plugin hooks.json holds one Interrupt entry, last, for the user source only', () => {
    const file = JSON.parse(
      readFileSync(join(process.cwd(), 'runtime/claude-plugin/hooks.json'), 'utf8'),
    ) as { hooks: Record<string, unknown> };
    expect(Object.keys(file.hooks).at(-1)).toBe('Interrupt');
    expect(file.hooks.Interrupt).toEqual([
      {
        matcher: 'user',
        hooks: [
          {
            type: 'command',
            command: `node "${PLUGIN_RUNTIME_ROOT}/hooks/usage-limit-stop.mjs"`,
            timeout: 10,
          },
        ],
      },
    ]);
  });

  it('AC-15: no other host maps the interrupt event and the Codex chains render none', () => {
    for (const [host, map] of Object.entries(NATIVE_HOOK_EVENTS)) {
      expect(map.nativeEvent.interrupt, host).toBe(
        host === 'claude-code' ? 'Interrupt' : undefined,
      );
    }
    for (const chain of [buildHostHookChain('codex-cli', env), buildCodexPluginHookChain(env)]) {
      expect(chain.some((line) => line.nativeEvent === 'Interrupt')).toBe(false);
      expect(chain.some((line) => line.command.includes('usage-limit-stop'))).toBe(false);
    }
  });

  it('AC-61: the rendered plugin hooks.json blocks on failure with a 10 second limit on the three gates', () => {
    const file = JSON.parse(
      readFileSync(join(process.cwd(), 'runtime/claude-plugin/hooks.json'), 'utf8'),
    ) as { hooks: Record<string, Array<{ hooks: Array<Record<string, unknown>> }>> };
    const entries = Object.values(file.hooks).flatMap((groups) =>
      groups.flatMap((group) => group.hooks),
    );
    const blocking = entries.filter((hook) => hook.onFailure === 'block');
    expect(blocking).toHaveLength(3);
    for (const name of ['agent-entry-gate', 'decision-pause-gate', 'capability-gate']) {
      expect(blocking.filter((hook) => String(hook.command).includes(name))).toHaveLength(1);
    }
    for (const hook of blocking) expect(hook.timeout).toBe(10);
  });

  it('AC-7, AC-11, AC-61 and AC-62: blocks on failure on the three gates and leaves the handback hook fail-open', () => {
    for (const chain of [hostChain(), pluginChain()]) {
      const blocking = chain.filter((line) => line.onFailure === 'block');
      expect(blocking.map((line) => line.script.split('"').join(''))).toEqual([
        'node agent-entry-gate.mjs',
        'node decision-pause-gate.mjs',
        'node capability-gate.mjs pre-mutation',
      ]);
      for (const line of blocking) expect(line.timeout).toBe(10);
      const handback = chain.find((line) => line.matcher === 'SubagentHandback')!;
      expect(handback.onFailure).toBeUndefined();
      expect(handback.timeout).toBe(10);
    }
  });

  it('renders the handback hook on Claude Code only', () => {
    expect(
      buildHostHookChain('codex-cli', env).some((line) =>
        line.command.includes('stage-agent-handback.mjs'),
      ),
    ).toBe(false);
  });
});
