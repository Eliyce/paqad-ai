import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { resolveRecipe } from '@/stage-isolation/recipes.js';
import { describe, expect, it } from 'vitest';

import { overlapScore } from '@/authoring/overlap';
import { STAGE_ORDER } from '@/pipeline/feature-development-policy';
import {
  renderClaudePluginStageAgents,
  renderStageAgentFiles,
} from '@/stage-isolation/agent-writer';
import {
  HIGH_TABLE_AGENTS,
  MANDATORY_STAGE_AGENTS,
  readStageReportStatus,
  REPORT_MAX_TOKENS,
  STAGE_REPORT_STATUSES,
  STAGE_AGENT_STAGES,
  agentNameForStage,
  AGENT_ENTRY_MARKER_FALLBACK,
  buildStageAgentBody,
  DEVELOPMENT_RESUME_LINE,
  SPEC_FOREGROUND_START_LINE,
  SPEC_HIGH_TABLE_HANDBACK_LINE,
  STAGE_AGENT_HARD_RULES,
  stageNoteLines,
  stageBriefFallbackLine,
  READ_ONLY_DO_NOT,
  WORK_QUICKLY_LINE,
} from '@/stage-isolation/stage-agents';
import { stageFromAgentType } from '@/stage-isolation/subagent-completion';

describe('stage-agent definitions', () => {
  it('defines exactly the six mandatory stages, excluding ticket_intake and delivery', () => {
    expect(STAGE_AGENT_STAGES).toEqual([
      'planning',
      'specification',
      'development',
      'review',
      'checks',
      'documentation_sync',
    ]);
    expect(STAGE_AGENT_STAGES).not.toContain('ticket_intake');
    expect(STAGE_AGENT_STAGES).not.toContain('delivery');
  });

  it('every stage agent maps to a real STAGE_ORDER stage', () => {
    for (const def of MANDATORY_STAGE_AGENTS) {
      expect(STAGE_ORDER).toContain(def.ledgerStage);
    }
    expect(MANDATORY_STAGE_AGENTS).toHaveLength(6);
  });

  it('names agents paqad-<stage> with hyphens', () => {
    expect(agentNameForStage('development')).toBe('paqad-development');
    expect(agentNameForStage('documentation_sync')).toBe('paqad-documentation-sync');
    expect(MANDATORY_STAGE_AGENTS.map((d) => d.agentName)).toContain('paqad-documentation-sync');
  });

  it('scopes tools per stage — development can edit, read-only stages cannot', () => {
    const dev = MANDATORY_STAGE_AGENTS.find((d) => d.ledgerStage === 'development')!;
    const review = MANDATORY_STAGE_AGENTS.find((d) => d.ledgerStage === 'review')!;
    expect(dev.claudeTools).toContain('Edit');
    expect(dev.claudeTools).toContain('Write');
    expect(review.claudeTools).not.toContain('Edit');
    for (const def of MANDATORY_STAGE_AGENTS) {
      expect(def.claudeTools).toContain('Bash');
    }
  });

  it('the cold-brief body carries the load steps, the stage verbs, and the hard rules', () => {
    const body = buildStageAgentBody(MANDATORY_STAGE_AGENTS[0]!, 'codex-cli');
    expect(body).toContain('framework-path.txt');
    expect(body).toContain('SE_SESSION');
    expect(body).toContain('stage begin planning');
    expect(body).toContain('Do not ask the human');
    expect(body).toContain('paused: D-<id>');
  });

  it('every body uses the authoring headings in order and carries the BLOCKED report shape', () => {
    for (const def of MANDATORY_STAGE_AGENTS) {
      for (const host of ['claude-code', 'codex-cli']) {
        const body = buildStageAgentBody(def, host);
        const headings = body.split('\n').filter((line) => line.startsWith('## '));
        expect(headings).toEqual([
          '## Objective',
          '## Procedure',
          '## Report',
          '## Stop when',
          '## Do not',
          '## Example',
        ]);
        for (const line of ['Status: BLOCKED', 'Decision needed:', 'Options:']) {
          expect(body).toContain(line);
        }
      }
    }
  });

  it('the claude-code Do not section names what enforces each line, codex keeps the hard rules', () => {
    for (const def of MANDATORY_STAGE_AGENTS) {
      const claude = buildStageAgentBody(def, 'claude-code');
      expect(claude).toContain(`stage begin ${def.ledgerStage}`);
      const doNot = claude.slice(claude.indexOf('## Do not'), claude.indexOf('## Example'));
      expect(doNot).toContain('no AskUserQuestion');
      expect(doNot).toContain('the capability gate blocks it');
      expect(doNot).toContain('`stage-agent-handback.mjs` refuses it');
      expect(doNot).not.toContain('holds a stage');
      const codex = buildStageAgentBody(def, 'codex-cli');
      for (const line of STAGE_AGENT_HARD_RULES) expect(codex).toContain(line);
      expect(codex).not.toContain('AskUserQuestion');
      expect(codex).not.toContain('.mjs');
    }
  });

  it('the claude-code body points at the stage brief and keeps the fallback and marker sentence', () => {
    for (const def of MANDATORY_STAGE_AGENTS) {
      const body = buildStageAgentBody(def, 'claude-code');
      expect(body).toContain(stageBriefFallbackLine(def.ledgerStage));
      expect(body).toContain(`run \`paqad-ai stage brief ${def.ledgerStage} --full\``);
      expect(body).not.toContain('docs/instructions/workflows/feature-development.yaml');
      expect(body).toContain(AGENT_ENTRY_MARKER_FALLBACK.join(' '));
      expect(body).toContain('No `## Your recipe` heading? Run the brief;');
      expect(body).toContain('still none, continue, reporting its repair');
      expect(body).not.toContain('reporting `paqad-ai update`');
      expect(body).not.toContain('heading in your context, return');
    }
  });

  it('the codex-cli body loads the framework itself instead of pointing at a stage brief', () => {
    for (const def of MANDATORY_STAGE_AGENTS) {
      const body = buildStageAgentBody(def, 'codex-cli');
      expect(body).toContain('Load `AGENT-ROUTER.md`');
      expect(body).toContain('.paqad/session/agent-entry/');
      expect(body).not.toContain(stageBriefFallbackLine(def.ledgerStage));
      expect(body).not.toContain('docs/instructions/workflows/feature-development.yaml');
    }
  });

  it('lets a read-only stage write only its stage input under .paqad/tmp/ with a heredoc', () => {
    expect(READ_ONLY_DO_NOT).toContain('`stage-agent-write-guard.mjs` blocks it');
    expect(READ_ONLY_DO_NOT).toContain('`.paqad/tmp/`, written with a shell heredoc');
    expect(READ_ONLY_DO_NOT).not.toContain('Do not edit or write files');
  });

  it('starts each stage through one command, on both hosts', () => {
    for (const def of MANDATORY_STAGE_AGENTS) {
      for (const host of ['claude-code', 'codex-cli']) {
        expect(buildStageAgentBody(def, host)).toContain(
          `4. \`paqad-ai stage begin ${def.ledgerStage} --agent ${def.agentName}\`.`,
        );
      }
    }
  });

  it('names the stage verb and the stage end command of each stage', () => {
    const verbs: Record<string, string> = {
      planning: 'paqad-ai plan compile',
      specification: 'paqad-ai spec freeze',
      development: 'paqad-ai stage begin development',
      review: 'paqad-ai review record',
      checks: 'paqad-ai checks run',
      documentation_sync: 'paqad-ai stage end documentation_sync',
    };
    for (const def of MANDATORY_STAGE_AGENTS) {
      const body = buildStageAgentBody(def, 'claude-code');
      expect(body).toContain(verbs[def.ledgerStage]);
      expect(body).toContain(`paqad-ai stage end ${def.ledgerStage}`);
    }
  });

  it('moved the work-quickly line into the two recipes that need it', () => {
    for (const def of MANDATORY_STAGE_AGENTS) {
      for (const host of ['claude-code', 'codex-cli']) {
        expect(buildStageAgentBody(def, host)).not.toContain(WORK_QUICKLY_LINE);
      }
    }
    for (const stage of ['checks', 'documentation_sync']) {
      expect(resolveRecipe(stage).body).toContain(WORK_QUICKLY_LINE.replace("doesn't", "doesn't"));
    }
  });

  it('moved the resume line into the development recipe', () => {
    for (const def of MANDATORY_STAGE_AGENTS) {
      expect(buildStageAgentBody(def, 'claude-code')).not.toContain(DEVELOPMENT_RESUME_LINE);
    }
    expect(resolveRecipe('development').body).toContain('You may be resumed');
  });

  it('says the orchestrator resumes a paused stage agent with the answer', () => {
    const rules = STAGE_AGENT_HARD_RULES.join('\n');
    expect(rules).toContain('orchestrator asks and resumes you');
    expect(rules).not.toContain('re-dispatches you');
  });

  it('the foreground line is in the specification brief, the body leaves it to the brief', () => {
    expect(SPEC_FOREGROUND_START_LINE).toBe(
      'Run `spec pipeline start` in the foreground. It returns within 20 seconds. Never background it and never poll `status`.',
    );
    for (const def of MANDATORY_STAGE_AGENTS) {
      expect(buildStageAgentBody(def, 'claude-code')).not.toContain(SPEC_FOREGROUND_START_LINE);
    }
    expect(stageNoteLines('specification')).toContain(SPEC_FOREGROUND_START_LINE);
  });

  it.each([
    'paqad-expert',
    'paqad:paqad-chief-architect',
    'paqad-foo',
    'paqad-documentation_sync',
    'xpaqad-planning',
  ])('stageFromAgentType returns null for %s', (agentType) => {
    expect(stageFromAgentType(agentType)).toBeNull();
  });
});

describe('stage-agent turn limits and Report sections', () => {
  const TURNS: Record<string, number> = {
    'paqad-planning': 100,
    'paqad-specification': 60,
    'paqad-development': 170,
    'paqad-review': 70,
    'paqad-checks': 20,
    'paqad-documentation-sync': 30,
    'paqad-expert': 20,
    'paqad-chief-architect': 30,
    'paqad-assessor': 25,
    'paqad-improver': 25,
    'paqad-adjudicator': 20,
    'paqad-choice-finder': 25,
  };
  const ONBOARDING_TURNS: Record<string, number> = {
    'paqad-onboarding-docs': 60,
    'paqad-onboarding-modules': 40,
    'paqad-onboarding-rules': 80,
    'paqad-onboarding-analyze': 60,
    'paqad-onboarding-scripts': 80,
  };

  it('sets maxTurns per the issue table on every stage and High Table agent', () => {
    const defs = [...MANDATORY_STAGE_AGENTS, ...HIGH_TABLE_AGENTS];
    expect(Object.fromEntries(defs.map((def) => [def.agentName, def.maxTurns]))).toEqual(TURNS);
  });

  it('AC-9: every rendered agent carries maxTurns, a token maximum, the artifact and a Status line', () => {
    for (const agent of renderStageAgentFiles('claude-code')) {
      const name = agent.name.replace(/\.md$/u, '');
      expect(agent.content).toContain(`\nmaxTurns: ${TURNS[name] ?? ONBOARDING_TURNS[name]}\n`);
      const report = agent.content.slice(agent.content.indexOf('\n## Report\n'));
      const cap = /under ([\d,]+) tokens/u.exec(report)?.[1];
      expect(cap, name).toBeDefined();
      expect(Number(cap!.replaceAll(',', '')), name).toBeLessThanOrEqual(REPORT_MAX_TOKENS);
      for (const status of STAGE_REPORT_STATUSES) expect(report).toContain(`\`Status: ${status}\``);
      expect(report).toContain('Leave ');
      expect(agent.content).not.toContain('—');
    }
  });

  it('AC-33: the Codex render keeps the must-not rules and states the turn limit in the Report', () => {
    const rendered = renderStageAgentFiles('codex-cli');
    expect(
      rendered.filter((agent) => agent.name.replace(/\.toml$/u, '') in ONBOARDING_TURNS),
    ).toHaveLength(5);
    for (const agent of rendered.filter((item) => item.name.replace(/\.toml$/u, '') in TURNS)) {
      const name = agent.name.replace(/\.toml$/u, '');
      expect(agent.content).toMatch(/(Do not|Never) ask the human/u);
      expect(agent.content).toMatch(/(Do not|Never) write into a feature bundle directory/u);
      expect(agent.content).toContain(`finish in at most ${TURNS[name]} turns`);
      expect(agent.content).toContain('## Report');
      expect(agent.content).not.toContain('—');
    }
  });

  it('FR-30: each stage description names its own stage and artifact and stays dispatched-only', () => {
    for (const def of MANDATORY_STAGE_AGENTS) {
      expect(def.description).toContain(`paqad ${def.ledgerStage.replace(/_/g, ' ')} stage:`);
      expect(def.description.endsWith('Dispatched by the paqad orchestrator only.')).toBe(true);
    }
    const all = [...MANDATORY_STAGE_AGENTS, ...HIGH_TABLE_AGENTS];
    for (const left of all) {
      for (const right of all) {
        if (left === right) continue;
        expect(overlapScore(left.description, right.description)).toBeLessThan(0.4);
      }
    }
  });
});

describe('readStageReportStatus (AC-32)', () => {
  it('advances only on DONE or DONE_WITH_CONCERNS', () => {
    expect(readStageReportStatus('plan.json\nStatus: DONE').advance).toBe(true);
    expect(readStageReportStatus('Status: DONE_WITH_CONCERNS').advance).toBe(true);
    expect(readStageReportStatus('Status: NEEDS_CONTEXT').advance).toBe(false);
    expect(readStageReportStatus('paused: D-01ABC\nStatus: BLOCKED')).toEqual({
      status: 'BLOCKED',
      advance: false,
      decision: 'D-01ABC',
      stated: true,
    });
  });

  it('reads a return with no Status line as BLOCKED, never DONE', () => {
    expect(readStageReportStatus('I ran out of turns.')).toEqual({
      status: 'BLOCKED',
      advance: false,
      decision: null,
      stated: false,
    });
  });
});

describe('stage agent returns the orchestrator can act on', () => {
  function renderedClaude(name: string): string {
    const file = renderStageAgentFiles('claude-code').find((agent) => agent.name === `${name}.md`);
    return file!.content;
  }

  it('AC-10: the checks example returns DONE_WITH_CONCERNS for failing checks', () => {
    const checks = renderedClaude('paqad-checks');
    expect(checks).toContain('one line per failing check and `Status: DONE_WITH_CONCERNS`');
    expect(checks).toContain('return `Status: DONE` only when every check is green');
    expect(checks).not.toMatch(/one line per failing check, and `Status: DONE`\./u);
  });

  it('AC-11: the specification agent hands the seated roles back with NEEDS_CONTEXT', () => {
    const spec = renderedClaude('paqad-specification');
    expect(stageNoteLines('specification')).toContain(SPEC_HIGH_TABLE_HANDBACK_LINE);
    expect(SPEC_HIGH_TABLE_HANDBACK_LINE).toContain(
      'return at once with `Status: NEEDS_CONTEXT` naming every seated role',
    );
    expect(spec).toContain('or you returned the seated experts');
  });
});

describe('AC-30 AC-42 decision text in stage agents and recipes', () => {
  const recipes = [
    'paqad-development-recipe',
    'paqad-planning-recipe',
    'paqad-documentation-sync-recipe',
  ].map((name) =>
    readFileSync(join(process.cwd(), 'runtime/base/skills', name, 'SKILL.md'), 'utf8'),
  );
  const bodies = MANDATORY_STAGE_AGENTS.map((def) => buildStageAgentBody(def, 'claude-code'));

  it('AC-30 every agent that can open a packet names check, suggest and the reused branch', () => {
    for (const recipe of recipes) {
      expect(recipe).toContain('earlier_check');
      expect(recipe).toContain('--read');
      expect(recipe).toContain('decision suggest');
      expect(recipe).toContain('"reused": true');
    }
    for (const body of [...bodies, STAGE_AGENT_HARD_RULES.join('\n')]) {
      expect(body).toContain('decision check');
      expect(body).toContain('--read');
      expect(body).toContain('decision suggest');
      expect(body).toContain('"reused": true');
    }
  });

  it('AC-30 none keeps "at once" after create', () => {
    for (const body of [...bodies, ...recipes, STAGE_AGENT_HARD_RULES.join('\n')]) {
      expect(body).not.toMatch(/decision create[^\n]*at once/u);
      expect(body).not.toContain('You opened a decision packet: return `Status: BLOCKED` at once');
    }
  });

  it('AC-30 the plugin agent files match the source', () => {
    for (const agent of renderClaudePluginStageAgents()) {
      expect(
        readFileSync(join(process.cwd(), 'runtime/claude-plugin/agents', agent.name), 'utf8'),
      ).toBe(agent.content);
    }
  });

  it('AC-42 no stage text or recipe names the always flag', () => {
    const agentFiles = renderClaudePluginStageAgents().map((agent) => agent.content);
    for (const text of [...agentFiles, ...recipes, ...bodies, STAGE_AGENT_HARD_RULES.join('\n')]) {
      expect(text).not.toContain('--always');
    }
  });

  it('INV-15 the High Table seats do not get the check and suggest text', () => {
    for (const agent of renderClaudePluginStageAgents()) {
      if (agent.name === 'paqad-expert.md' || agent.name === 'paqad-chief-architect.md') {
        expect(agent.content).not.toContain('decision suggest');
      }
    }
  });
});

describe('agent mirror drift reads the folder on disk (FR-44)', () => {
  it('AC-51: a fresh checkout passes, one stale agent is named, and only present agents are compared', async () => {
    const { mkdtempSync, mkdirSync, rmSync, unlinkSync, writeFileSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const {
      agentMirrorDrift,
      writeClaudePluginStageAgents,
      renderClaudePluginStageAgents,
      withManagedMarker,
    } = await import('@/stage-isolation/agent-writer.js');
    const root = mkdtempSync(join(tmpdir(), 'paqad-mirror-drift-'));
    try {
      writeClaudePluginStageAgents(join(root, 'runtime/claude-plugin/agents'));
      expect(agentMirrorDrift(root)).toEqual([]);
      const agents = join(root, '.claude/agents');
      mkdirSync(agents, { recursive: true });
      const [first, second] = renderClaudePluginStageAgents();
      writeFileSync(join(agents, first!.name), withManagedMarker(first!.content));
      expect(agentMirrorDrift(root)).toEqual([]);
      writeFileSync(join(agents, second!.name), 'stale\n');
      expect(agentMirrorDrift(root)).toEqual([`.claude/agents/${second!.name}`]);
      unlinkSync(join(agents, second!.name));
      expect(agentMirrorDrift(root)).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('agent mirror parity', () => {
  it('AC-32 the agent mirrors in this repo match their source', async () => {
    const { agentMirrorDrift } = await import('@/stage-isolation/agent-writer.js');
    expect(agentMirrorDrift(process.cwd())).toEqual([]);
  });

  it('AC-32 a drifted mirror under either folder fails naming the file', async () => {
    const { agentMirrorDrift, withManagedMarker } =
      await import('@/stage-isolation/agent-writer.js');
    const { mkdtempSync, mkdirSync, rmSync, writeFileSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const root = mkdtempSync(join(tmpdir(), 'paqad-mirror-'));
    try {
      for (const dir of ['.claude/agents', 'runtime/claude-plugin/agents']) {
        mkdirSync(join(root, dir), { recursive: true });
        for (const agent of renderClaudePluginStageAgents()) {
          const content =
            dir === '.claude/agents' ? withManagedMarker(agent.content) : agent.content;
          writeFileSync(join(root, dir, agent.name), content);
        }
      }
      expect(agentMirrorDrift(root)).toEqual([]);
      writeFileSync(join(root, '.claude/agents/paqad-development.md'), 'edited\n');
      writeFileSync(join(root, 'runtime/claude-plugin/agents/paqad-chief-architect.md'), 'x\n');
      expect(agentMirrorDrift(root)).toEqual([
        '.claude/agents/paqad-development.md',
        'runtime/claude-plugin/agents/paqad-chief-architect.md',
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
