import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  buildNativeHookConfigFile,
  mergeNativeHooks,
} from '@/adapters/shared/native-hook-config.js';
import {
  buildHostHookChain,
  buildPluginHookChain,
  capabilityGateCommand,
  completionRecordCommand,
  DEFAULT_HOOK_ADAPTER,
  hookCommand,
  NATIVE_HOOK_EVENTS,
  PAQAD_HOOK_EVENT_ORDER,
  PAQAD_STAGE_HELPER_MATCHER,
  PAQAD_SUBAGENT_START_MATCHER,
  rendersFullHookChain,
  type RenderedHook,
} from '@/adapters/shared/paqad-hooks.js';

const ENV = { PAQAD_FRAMEWORK_HOME: '/fake/home/.paqad-ai/current' } as NodeJS.ProcessEnv;

describe('paqad-hooks command builders', () => {
  it('capabilityGateCommand appends the host argv only for a non-default host', () => {
    expect(capabilityGateCommand('pre-mutation', undefined, ENV)).toBe(
      'node "/fake/home/.paqad-ai/current/hooks/capability-gate.mjs" pre-mutation',
    );
    expect(capabilityGateCommand('completion', DEFAULT_HOOK_ADAPTER, ENV)).toBe(
      'node "/fake/home/.paqad-ai/current/hooks/capability-gate.mjs" completion',
    );
    expect(capabilityGateCommand('pre-mutation', 'codex-cli', ENV)).toBe(
      'node "/fake/home/.paqad-ai/current/hooks/capability-gate.mjs" pre-mutation codex-cli',
    );
  });

  it('completionRecordCommand appends the adapter only when given', () => {
    expect(completionRecordCommand(undefined, ENV)).toBe(
      'node "/fake/home/.paqad-ai/current/hooks/verification-record.mjs"',
    );
    expect(completionRecordCommand('gemini-cli', ENV)).toBe(
      'node "/fake/home/.paqad-ai/current/hooks/verification-record.mjs" gemini-cli',
    );
  });

  it('rendersFullHookChain is true only for the pre-and-completion hosts', () => {
    expect(rendersFullHookChain('claude-code')).toBe(true);
    expect(rendersFullHookChain('codex-cli')).toBe(true);
    expect(rendersFullHookChain('gemini-cli')).toBe(false);
    expect(rendersFullHookChain('cursor')).toBe(false);
  });

  const distinctEvents = (chain: RenderedHook[]): string[] => {
    const seen: string[] = [];
    for (const hook of chain) {
      if (!seen.includes(hook.nativeEvent)) seen.push(hook.nativeEvent);
    }
    return seen;
  };

  it('buildHostHookChain renders every event of the npm route in the fixed order and throws for an unknown host', () => {
    const chain = buildHostHookChain('claude-code', ENV);
    expect(distinctEvents(chain)).toEqual([
      ...new Set(
        PAQAD_HOOK_EVENT_ORDER.filter((event) => event !== 'interrupt').map(
          (event) => NATIVE_HOOK_EVENTS['claude-code'].nativeEvent[event],
        ),
      ),
    ]);
    expect(PAQAD_HOOK_EVENT_ORDER.at(-1)).toBe('interrupt');
    expect(() => buildHostHookChain('nope-host', ENV)).toThrow(/no native hook event map/);
  });

  it('AC-11: buildHostHookChain renders SubagentStop after Stop, then the skill and agent delegation PostToolUse entries, then the delegation SubagentStop entry', () => {
    const chain = buildHostHookChain('claude-code', ENV);
    expect(distinctEvents(chain).slice(-4)).toEqual([
      'SubagentStop',
      'PostToolUse',
      'StopFailure',
      'Notification',
    ]);
    const post = chain.filter((hook) => hook.nativeEvent === 'PostToolUse');
    expect(post.map((hook) => [hook.matcher, hook.onFailure, hook.timeout])).toEqual([
      ['Skill|Read', undefined, undefined],
      ['Agent|Task', undefined, undefined],
    ]);
    expect(post[0]?.command).toContain('skill-activation.mjs');
    expect(post[1]?.command).toContain('agent-delegation.mjs');
    const subagent = chain.filter((hook) => hook.nativeEvent === 'SubagentStop');
    expect(subagent.map((hook) => hook.matcher)).toEqual(['^(paqad:)?paqad-', '.*']);
    expect(subagent[0]?.command).toContain('stage-agent-completion.mjs');
    expect(subagent[1]?.command).toContain('agent-delegation.mjs');
    expect(chain.at(-3)?.command).toContain('agent-delegation.mjs');
    expect(chain.slice(-2).map((hook) => hook.command)).toEqual([
      expect.stringContaining('usage-limit-stop.mjs'),
      expect.stringContaining('usage-limit-stop.mjs'),
    ]);
    expect(
      buildHostHookChain('codex-cli', ENV).some((hook) =>
        hook.command.includes('agent-delegation.mjs'),
      ),
    ).toBe(false);
  });

  it('the Codex chain gets the same SubagentStop matcher and host argv', () => {
    const chain = buildHostHookChain('codex-cli', ENV);
    const subagent = chain.find((hook) => hook.nativeEvent === 'SubagentStop');
    expect(subagent?.matcher).toBe('^(paqad:)?paqad-');
    expect(subagent?.command).toContain('stage-agent-completion.mjs');
    expect(subagent?.command).toMatch(/ codex-cli$/);
  });

  it('claude-code renders one SubagentStart seed hook with the stage-helper and onboarding agent matcher and a timeout, before SubagentStop', () => {
    const chain = buildHostHookChain('claude-code', ENV);
    const starts = chain.filter((hook) => hook.nativeEvent === 'SubagentStart');
    expect(starts).toEqual([
      {
        nativeEvent: 'SubagentStart',
        matcher: PAQAD_SUBAGENT_START_MATCHER,
        command: 'node "/fake/home/.paqad-ai/current/hooks/stage-agent-start.mjs"',
        timeout: 10,
      },
    ]);
    const events = distinctEvents(chain);
    expect(events.indexOf('SubagentStart')).toBe(events.indexOf('SubagentStop') - 1);
  });

  it('FR-26 AC-17: the Codex chain wires SubagentStart with the stage-agent matcher and codex-cli argv', () => {
    const chain = buildHostHookChain('codex-cli', ENV);
    const start = chain.filter((hook) => hook.nativeEvent === 'SubagentStart');
    expect(start).toHaveLength(1);
    expect(start[0]!.matcher).toBe(PAQAD_SUBAGENT_START_MATCHER);
    expect(start[0]!.command).toMatch(/stage-agent-start\.mjs" codex-cli$/);
    expect(start[0]!.timeout).toBe(10);
    expect(distinctEvents(chain).at(-1)).toBe('SubagentStop');
    expect(NATIVE_HOOK_EVENTS['codex-cli'].nativeEvent['subagent-start']).toBe('SubagentStart');
  });

  it('the plugin chain carries the same SubagentStart entry and keeps SubagentStop last before the skill PostToolUse entry', () => {
    const chain = buildPluginHookChain(ENV);
    const start = chain.find((hook) => hook.nativeEvent === 'SubagentStart');
    expect(start?.matcher).toBe(PAQAD_SUBAGENT_START_MATCHER);
    expect(start?.timeout).toBe(10);
    expect(start?.command).toContain('stage-agent-start.mjs');
    expect(distinctEvents(chain).slice(-5)).toEqual([
      'SubagentStop',
      'PostToolUse',
      'StopFailure',
      'Notification',
      'Interrupt',
    ]);
    expect(chain.filter((hook) => hook.timeout !== undefined)).toHaveLength(8);
  });

  it('fail-closed hooks keep their block-on-failure entries and the seed hook carries none', () => {
    const chain = buildHostHookChain('claude-code', ENV);
    const blocking = chain.filter((hook) => hook.onFailure === 'block');
    expect(blocking.map((hook) => hook.command.match(/hooks\/([^"]+)/)?.[1])).toEqual([
      'agent-entry-gate.mjs',
      'decision-pause-gate.mjs',
      'capability-gate.mjs',
    ]);
    const start = chain.find((hook) => hook.nativeEvent === 'SubagentStart');
    expect(start?.onFailure).toBeUndefined();
  });
});

describe('PAQAD_STAGE_HELPER_MATCHER', () => {
  const matcher = new RegExp(PAQAD_STAGE_HELPER_MATCHER);
  it.each([
    'paqad-planning',
    'paqad-specification',
    'paqad-development',
    'paqad-review',
    'paqad-checks',
    'paqad-documentation-sync',
    'paqad:paqad-planning',
    'paqad:paqad-documentation-sync',
  ])('matches the stage helper %s', (agentType) => {
    expect(matcher.test(agentType)).toBe(true);
  });

  it.each([
    'paqad-expert',
    'paqad:paqad-chief-architect',
    'paqad-foo',
    'paqad-documentation_sync',
    'xpaqad-planning',
    'paqad-planning-extra',
    'Explore',
    '',
  ])('does not match %s', (agentType) => {
    expect(matcher.test(agentType)).toBe(false);
  });
});

describe('mergeNativeHooks', () => {
  const chain: RenderedHook[] = [
    { nativeEvent: 'PreToolUse', matcher: 'X', command: 'node paqad-a' },
    { nativeEvent: 'Stop', command: 'node paqad-b' },
  ];

  it('preserves an unknown top-level key and an unmanaged event untouched', () => {
    const existing = {
      model: 'gpt-5',
      hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'echo start' }] }] },
    };
    const next = mergeNativeHooks(existing, chain) as {
      model: string;
      hooks: Record<string, { hooks: { command: string }[] }[]>;
    };
    expect(next.model).toBe('gpt-5');
    expect(next.hooks.SessionStart[0].hooks[0].command).toBe('echo start');
    expect(next.hooks.PreToolUse[0].hooks[0].command).toBe('node paqad-a');
    expect(next.hooks.Stop[0].hooks[0].command).toBe('node paqad-b');
  });

  it('treats a non-object hooks field as empty', () => {
    const next = mergeNativeHooks({ hooks: 'oops' }, chain) as {
      hooks: Record<string, unknown[]>;
    };
    expect(next.hooks.PreToolUse).toHaveLength(1);
  });

  it('prunes an exact legacy command and a retired basename, then appends once (idempotent)', () => {
    const existing = {
      hooks: {
        PreToolUse: [
          {
            matcher: 'X',
            hooks: [{ type: 'command', command: '~/.paqad-ai/current/hooks/old.sh' }],
          },
          {
            matcher: 'X',
            hooks: [{ type: 'command', command: 'node "/abs/hooks/rule-script-enforce.mjs"' }],
          },
          { matcher: 'X', hooks: [{ type: 'command', command: 'node paqad-a' }] },
          { matcher: 'X', hooks: [{ type: 'command', command: 'echo keep-me' }] },
        ],
      },
    };
    const next = mergeNativeHooks(existing, chain, new Set(['~/.paqad-ai/current/hooks/old.sh']), [
      'rule-script-enforce.mjs',
    ]) as { hooks: Record<string, { hooks: { command: string }[] }[]> };
    const commands = next.hooks.PreToolUse.flatMap((g) => g.hooks.map((h) => h.command));
    expect(commands).not.toContain('~/.paqad-ai/current/hooks/old.sh');
    expect(commands.some((c) => c.includes('rule-script-enforce.mjs'))).toBe(false);
    expect(commands).toContain('echo keep-me');
    expect(commands.filter((c) => c === 'node paqad-a')).toHaveLength(1);
  });
});

describe('buildNativeHookConfigFile transform', () => {
  it('applies the post-merge transform and serializes with a trailing newline', () => {
    const root = mkdtempSync(join(tmpdir(), 'paqad-nhc-'));
    const file = buildNativeHookConfigFile({
      projectRoot: root,
      settingsPath: '.host/hooks.json',
      chain: [{ nativeEvent: 'Stop', command: 'node paqad-b' }],
      transform: (merged) => ({ ...merged, extra: true }),
    });
    expect(file.path).toBe('.host/hooks.json');
    expect(file.autoUpdate).toBe(true);
    expect(file.content.endsWith('\n')).toBe(true);
    const json = JSON.parse(file.content) as { extra?: boolean };
    expect(json.extra).toBe(true);
  });

  it('reads an existing on-disk file and merges into it', () => {
    const root = mkdtempSync(join(tmpdir(), 'paqad-nhc2-'));
    const full = join(root, '.host/hooks.json');
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(
      full,
      JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo user' }] }] } }),
    );
    const file = buildNativeHookConfigFile({
      projectRoot: root,
      settingsPath: '.host/hooks.json',
      chain: [{ nativeEvent: 'Stop', command: hookCommand('verification-completion.mjs', ENV) }],
    });
    expect(file.content).toContain('echo user');
    expect(file.content).toContain('verification-completion.mjs');
  });

  it('treats an existing settings file that is a JSON array (not an object) as empty', () => {
    const root = mkdtempSync(join(tmpdir(), 'paqad-nhc3-'));
    const full = join(root, '.host/hooks.json');
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, '[]');
    const file = buildNativeHookConfigFile({
      projectRoot: root,
      settingsPath: '.host/hooks.json',
      chain: [{ nativeEvent: 'Stop', command: 'node paqad-b' }],
    });
    const json = JSON.parse(file.content) as { hooks: Record<string, { hooks: unknown[] }[]> };
    expect(json.hooks.Stop[0].hooks).toHaveLength(1);
  });

  it('treats an existing settings file with unparseable JSON as empty', () => {
    const root = mkdtempSync(join(tmpdir(), 'paqad-nhc5-'));
    const full = join(root, '.host/hooks.json');
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, '{ this is not json');
    const file = buildNativeHookConfigFile({
      projectRoot: root,
      settingsPath: '.host/hooks.json',
      chain: [{ nativeEvent: 'Stop', command: 'node paqad-b' }],
    });
    const json = JSON.parse(file.content) as { hooks: Record<string, { hooks: unknown[] }[]> };
    expect(json.hooks.Stop[0].hooks).toHaveLength(1);
  });

  it('rethrows a non-ENOENT read error (e.g. the settings path is a directory)', () => {
    const root = mkdtempSync(join(tmpdir(), 'paqad-nhc4-'));
    mkdirSync(join(root, '.host/hooks.json'), { recursive: true });
    expect(() =>
      buildNativeHookConfigFile({
        projectRoot: root,
        settingsPath: '.host/hooks.json',
        chain: [{ nativeEvent: 'Stop', command: 'node paqad-b' }],
      }),
    ).toThrow();
  });
});

describe('fail-closed edit gates', () => {
  it('Claude renders onFailure:block + timeout:10 on exactly the three edit gates', () => {
    const chain = buildHostHookChain('claude-code', ENV);
    const withPolicy = chain.filter((hook) => hook.onFailure !== undefined);
    expect(withPolicy).toHaveLength(3);
    for (const hook of withPolicy) {
      expect(hook.onFailure).toBe('block');
      expect(hook.timeout).toBe(10);
    }
    const commands = withPolicy.map((hook) => hook.command);
    expect(commands.some((cmd) => cmd.includes('agent-entry-gate.mjs'))).toBe(true);
    expect(commands.some((cmd) => cmd.includes('decision-pause-gate.mjs'))).toBe(true);
    expect(
      commands.some((cmd) => cmd.includes('capability-gate.mjs') && cmd.includes('pre-mutation')),
    ).toBe(true);
    const completion = chain.find(
      (hook) => hook.command.includes('capability-gate.mjs') && hook.command.includes('completion'),
    );
    expect(completion?.onFailure).toBeUndefined();
  });

  it('Codex renders no fail-closed policy, and only the SubagentStart seed carries a timeout', () => {
    const chain = buildHostHookChain('codex-cli', ENV);
    expect(chain.every((hook) => hook.onFailure === undefined)).toBe(true);
    expect(
      chain.filter((hook) => hook.timeout !== undefined).map((hook) => hook.nativeEvent),
    ).toEqual(['SubagentStart']);
  });

  it('mergeNativeHooks emits onFailure/timeout onto the rendered gate entry', () => {
    const chain = buildHostHookChain('claude-code', ENV);
    const merged = mergeNativeHooks({}, chain) as {
      hooks: {
        PreToolUse: Array<{
          hooks: Array<{ command: string; onFailure?: string; timeout?: number }>;
        }>;
      };
    };
    const entries = merged.hooks.PreToolUse.flatMap((group) => group.hooks);
    const entry = entries.find((hook) => hook.command.includes('agent-entry-gate.mjs'));
    expect(entry?.onFailure).toBe('block');
    expect(entry?.timeout).toBe(10);
  });
});
