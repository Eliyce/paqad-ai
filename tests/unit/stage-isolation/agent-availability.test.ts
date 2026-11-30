import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { execa } from 'execa';
import { afterEach, describe, expect, it } from 'vitest';

import {
  STAGE_AGENT_MISSING_CONTEXT,
  STAGE_AGENT_MISSING_MESSAGE,
  claudeStageAgentSource,
  stageDispatchStopHookOutput,
  stageDispatchStopMessage,
} from '@/stage-isolation/agent-availability.js';
import { MANDATORY_STAGE_AGENTS } from '@/stage-isolation/stage-agents.js';

const HOOK = join(process.cwd(), 'runtime/hooks/agent-entry-session-start.mjs');

const roots: string[] = [];
function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'paqad-agent-availability-'));
  roots.push(root);
  return root;
}
afterEach(() => {
  while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true });
});

function writeHomeCopies(home: string, skip?: string): void {
  const dir = join(home, '.claude', 'agents');
  mkdirSync(dir, { recursive: true });
  for (const def of MANDATORY_STAGE_AGENTS) {
    if (def.agentName === skip) continue;
    writeFileSync(join(dir, `${def.agentName}.md`), '---\nname: x\n---\n', 'utf8');
  }
}

function writePluginInstall(home: string): void {
  const dir = join(home, '.claude', 'plugins');
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'installed_plugins.json'),
    JSON.stringify({
      version: 2,
      plugins: { 'paqad@eliyce': [{ scope: 'user', installPath: home }] },
    }),
    'utf8',
  );
}

function onboard(root: string, adapter = 'claude-code'): void {
  mkdirSync(join(root, '.paqad'), { recursive: true });
  writeFileSync(join(root, '.paqad', 'framework-path.txt'), '~/.paqad-ai/current\n', 'utf8');
  writeFileSync(
    join(root, '.paqad', 'onboarding-manifest.json'),
    JSON.stringify({ adapter }),
    'utf8',
  );
}

describe('Claude Code stage agent source', () => {
  it('reads the plugin first, then the home copy, then nothing', () => {
    const home = tempRoot();
    expect(claudeStageAgentSource({ homeDir: home })).toBeNull();
    writeHomeCopies(home);
    expect(claudeStageAgentSource({ homeDir: home })).toBe('home');
    writePluginInstall(home);
    expect(claudeStageAgentSource({ homeDir: home })).toBe('plugin');
  });

  it('AC-5: counts a full copy committed in the project, so a cloud session is not stopped', () => {
    const home = tempRoot();
    const project = tempRoot();
    onboard(project);
    writeHomeCopies(project);
    expect(
      claudeStageAgentSource({ homeDir: home, projectRoot: project, pluginInstalled: false }),
    ).toBe('project');
    expect(
      stageDispatchStopHookOutput(project, { homeDir: home, pluginInstalled: false }),
    ).toBeNull();
    rmSync(join(project, '.claude', 'agents', 'paqad-review.md'));
    expect(
      stageDispatchStopHookOutput(project, { homeDir: home, pluginInstalled: false }),
    ).not.toBeNull();
  });

  it('AC-7: a plugin switched off in settings does not count, so the stop message shows', () => {
    const home = tempRoot();
    onboard(home);
    writePluginInstall(home);
    expect(stageDispatchStopHookOutput(home, { homeDir: home })).toBeNull();
    writeFileSync(
      join(home, '.claude', 'settings.json'),
      JSON.stringify({ enabledPlugins: { 'paqad@eliyce': false } }),
    );
    expect(stageDispatchStopHookOutput(home, { homeDir: home })).not.toBeNull();
  });

  it('treats a home copy missing one stage agent as no home copy', () => {
    const home = tempRoot();
    writeHomeCopies(home, 'paqad-review');
    expect(claudeStageAgentSource({ homeDir: home, pluginInstalled: false })).toBeNull();
  });
});

describe('stop when a dispatch finds no stage agent', () => {
  it('AC-50: stops with the one FR-43 line and refuses a main-session or general agent fallback', () => {
    const home = tempRoot();
    expect(stageDispatchStopMessage({ homeDir: home, pluginInstalled: false })).toBe(
      STAGE_AGENT_MISSING_MESSAGE,
    );
    expect(STAGE_AGENT_MISSING_MESSAGE).toBe(
      "paqad's stage agents load from the next session. Start a new session to continue.",
    );
    expect(STAGE_AGENT_MISSING_MESSAGE.split('\n')).toHaveLength(1);
    expect(STAGE_AGENT_MISSING_CONTEXT).toContain(
      'instead of running the stage in the main session or handing it to a general agent',
    );
    expect(stageDispatchStopMessage({ homeDir: home, pluginInstalled: true })).toBeNull();
  });

  it('stays silent for a project not onboarded for Claude Code', () => {
    const home = tempRoot();
    expect(stageDispatchStopHookOutput(home, { homeDir: home, pluginInstalled: false })).toBeNull();
    onboard(home, 'codex-cli');
    expect(stageDispatchStopHookOutput(home, { homeDir: home, pluginInstalled: false })).toBeNull();
  });

  it('renders a visible system message and the stop instruction for the session', () => {
    const home = tempRoot();
    onboard(home);
    const parsed = JSON.parse(
      stageDispatchStopHookOutput(home, { homeDir: home, pluginInstalled: false })!,
    ) as { systemMessage: string; hookSpecificOutput: { additionalContext: string } };
    expect(parsed.systemMessage).toBe(STAGE_AGENT_MISSING_MESSAGE);
    expect(parsed.hookSpecificOutput.additionalContext).toContain('stop and show the Developer');
    writeHomeCopies(home);
    expect(stageDispatchStopHookOutput(home, { homeDir: home, pluginInstalled: false })).toBeNull();
  });

  it('AC-50: the session-start hook prints the stop line when the session started with no agent source, and the refresh fixes the next session', async () => {
    const root = tempRoot();
    onboard(root);
    const env = {
      PATH: process.env.PATH ?? '',
      HOME: root,
      USERPROFILE: root,
      CLAUDE_PROJECT_DIR: root,
      PAQAD_HOUSEKEEPING_ENABLED: 'false',
    };
    const missing = await execa('node', [HOOK], {
      input: JSON.stringify({ session_id: 's-1', source: 'startup' }),
      env,
      extendEnv: false,
      reject: false,
    });
    expect(missing.stdout).toContain('load from the next session');
    expect(missing.stdout).not.toContain('general-purpose');
    expect(existsSync(join(root, '.claude', 'agents', 'paqad-planning.md'))).toBe(true);

    rmSync(join(root, '.claude', 'agents'), { recursive: true, force: true });
    writeHomeCopies(root);
    const present = await execa('node', [HOOK], {
      input: JSON.stringify({ session_id: 's-1', source: 'startup' }),
      env,
      extendEnv: false,
      reject: false,
    });
    expect(present.stdout).not.toContain('load from the next session');
  });

  it('the session-start hook stays silent off Claude Code', async () => {
    const root = tempRoot();
    onboard(root);
    const result = await execa('node', [HOOK], {
      input: JSON.stringify({ session_id: 's-1', source: 'startup' }),
      env: {
        PATH: process.env.PATH ?? '',
        HOME: root,
        USERPROFILE: root,
        PAQAD_PROJECT_ROOT: root,
        PAQAD_HOUSEKEEPING_ENABLED: 'false',
      },
      extendEnv: false,
      reject: false,
    });
    expect(result.stdout).toBe('');
  });
});
