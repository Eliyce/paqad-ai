import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import {
  buildCodexPluginHookChain,
  buildHostHookChain,
  PAQAD_ONBOARDING_AGENT_MATCHER,
  PAQAD_STAGE_AGENT_MATCHER,
  PAQAD_STAGE_HELPER_MATCHER,
  PAQAD_SUBAGENT_START_MATCHER,
  stageAgentMatchers,
} from '@/adapters/shared/paqad-hooks.js';
import {
  agentsIgnoreLines,
  AGENTS_IGNORE_LINES,
  skillsIgnoreLines,
  SKILLS_IGNORE_LINES,
} from '@/onboarding/gitignore-writer.js';

const ACME = { namespace: 'acme', prefix: 'acme-' };

describe('hook matchers and ignore lines from the agent prefix (AC-13, AC-14, AC-15)', () => {
  it('AC-15 the default naming gives today strings byte for byte', () => {
    expect(PAQAD_STAGE_AGENT_MATCHER).toBe('^(paqad:)?paqad-');
    expect(PAQAD_STAGE_HELPER_MATCHER).toBe(
      '^(paqad:)?paqad-(planning|specification|development|review|checks|documentation-sync)$',
    );
    expect(PAQAD_ONBOARDING_AGENT_MATCHER).toBe(
      '^(paqad:)?paqad-onboarding-(docs|modules|rules|analyze|scripts)$',
    );
    expect(PAQAD_SUBAGENT_START_MATCHER).toBe(
      '^(paqad:)?paqad-(planning|specification|development|review|checks|documentation-sync|assessor|improver|adjudicator|choice-finder|onboarding-(docs|modules|rules|analyze|scripts))$',
    );
    expect(AGENTS_IGNORE_LINES).toEqual([
      '# paqad writes and refreshes these files itself. Never commit them.',
      'paqad-*',
    ]);
    expect(SKILLS_IGNORE_LINES).toEqual([
      '# paqad writes and refreshes these folders itself. Never commit them.',
      'paqad-*/',
    ]);
    expect(
      buildHostHookChain('codex-cli', {}, { naming: { namespace: 'paqad', prefix: 'paqad-' } }),
    ).toEqual(buildHostHookChain('codex-cli', {}));
  });

  it('AC-13 the acme matchers match acme:acme-planning and acme-planning', () => {
    const matchers = stageAgentMatchers(ACME);
    for (const pattern of [matchers.stageAgent, matchers.stageHelper, matchers.subagentStart]) {
      expect(new RegExp(pattern).test('acme:acme-planning')).toBe(true);
      expect(new RegExp(pattern).test('acme-planning')).toBe(true);
    }
    expect(new RegExp(matchers.onboardingAgent).test('acme-onboarding-docs')).toBe(true);
    const chain = buildHostHookChain('codex-cli', {}, { naming: ACME });
    expect(chain.some((hook) => hook.matcher === matchers.stageAgent)).toBe(true);
    expect(chain.some((hook) => hook.matcher === PAQAD_STAGE_AGENT_MATCHER)).toBe(false);
  });

  it.each(['assessor', 'improver', 'adjudicator', 'choice-finder'])(
    'AC-3 the shipped hook files of both hosts start the %s with its id',
    (agent) => {
      const shipped = JSON.parse(readFileSync('runtime/claude-plugin/hooks.json', 'utf8')) as {
        hooks: { SubagentStart: { matcher: string }[] };
      };
      const codex = buildCodexPluginHookChain({}).filter(
        (hook) => hook.nativeEvent === 'SubagentStart',
      );
      const acme = stageAgentMatchers(ACME).subagentStart;
      expect(new RegExp(shipped.hooks.SubagentStart[0].matcher).test(`paqad:paqad-${agent}`)).toBe(
        true,
      );
      expect(codex).toHaveLength(1);
      expect(new RegExp(codex[0].matcher!).test(`paqad-${agent}`)).toBe(true);
      expect(new RegExp(acme).test(`acme:acme-${agent}`)).toBe(true);
    },
  );

  it('AC-14 a user agent named planner matches no stage matcher', () => {
    const matchers = stageAgentMatchers(ACME);
    for (const pattern of Object.values(matchers)) {
      expect(new RegExp(pattern).test('planner')).toBe(false);
      expect(new RegExp(pattern).test('paqad-planning')).toBe(false);
    }
  });

  it('AC-16 the ignore block keeps the old paqad- line only while old files remain', () => {
    expect(agentsIgnoreLines('acme-', false)).toEqual([
      '# paqad writes and refreshes these files itself. Never commit them.',
      'acme-*',
    ]);
    expect(agentsIgnoreLines('acme-', true)).toContain('paqad-*');
    expect(skillsIgnoreLines('acme-', true)).toEqual([
      '# paqad writes and refreshes these folders itself. Never commit them.',
      'acme-*/',
      'paqad-*/',
    ]);
  });
});
