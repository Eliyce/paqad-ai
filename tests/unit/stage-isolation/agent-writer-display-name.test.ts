import { describe, expect, it } from 'vitest';

import {
  agentBranding,
  brandAgentText,
  renderClaudePluginStageAgents,
  renderStageAgentFiles,
} from '@/stage-isolation/agent-writer.js';

import { writeBundleYaml } from '../_helpers/bundle-fixture.js';
import { useTempRoots } from '../_helpers/temp-roots.js';

const tempRoot = useTempRoots('paqad-agent-name-');
const BARE_PAQAD = /(?<![./\w$-])paqad(?![\w@-])/;

describe('generated agents carry the project names (AC-6, AC-7, AC-13)', () => {
  it('AC-6 agents written for an Acme project are named acme-* and labelled Acme', () => {
    const root = tempRoot();
    writeBundleYaml(root);
    const agents = renderStageAgentFiles('claude-code', undefined, {
      branding: agentBranding(root),
    });
    expect(agents.length).toBeGreaterThan(0);
    for (const agent of agents) {
      expect(agent.name).toMatch(/^acme-/);
      const description = /^description: (.*)$/m.exec(agent.content)?.[1] ?? '';
      expect(description).not.toMatch(BARE_PAQAD);
      expect(agent.content).not.toMatch(/(?<![./\w$-])paqad-(?!ai\b)[a-z]/);
    }
    expect(agents.find((agent) => agent.name === 'acme-planning.md')?.content).toContain(
      '--agent acme-planning',
    );
  });

  it('AC-7 without bundle.yaml the agents are the shipped ones, byte for byte', () => {
    const plain = renderStageAgentFiles('claude-code', undefined, {
      branding: agentBranding(tempRoot()),
    });
    expect(plain).toEqual(renderClaudePluginStageAgents());
  });

  it('keeps paths, the command name and variables', () => {
    const branding = { displayName: 'Acme', agentPrefix: 'acme-', namespace: 'acme' };
    expect(
      brandAgentText('run paqad-ai in .paqad/ with PAQAD_HOME for paqad:paqad-review', branding),
    ).toBe('run paqad-ai in .paqad/ with PAQAD_HOME for acme:acme-review');
    expect(brandAgentText('the paqad orchestrator', branding)).toBe('the Acme orchestrator');
  });
});

describe('a $ in a name stays literal in generated agents', () => {
  it('AC-6 never expands $& or $ quote patterns', () => {
    const branding = { displayName: 'A$&B', agentPrefix: 'acme-', namespace: 'acme' };
    expect(brandAgentText('the paqad orchestrator', branding)).toBe('the A$&B orchestrator');
  });
});
