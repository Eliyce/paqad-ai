import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AdapterFactory } from '@/adapters';

const FIXED_HOME = '/fake/home/.paqad-ai/current';

async function renderCodexHooks(): Promise<string> {
  const projectRoot = mkdtempSync(join(tmpdir(), 'paqad-golden-codex-'));
  const files = await AdapterFactory.create('codex-cli').generateConfig({
    frameworkPath: '.paqad/framework-path.txt',
    rulesPath: 'docs/instructions/rules',
    projectRoot,
  });
  const file = files.find((candidate) => candidate.path === '.codex/hooks.json');
  if (!file) throw new Error('codex-cli did not generate .codex/hooks.json');
  return file.content;
}

describe('#924 the npm route Codex hooks file', () => {
  beforeEach(() => {
    vi.stubEnv('PAQAD_FRAMEWORK_HOME', FIXED_HOME);
    vi.stubEnv('PAQAD_TEAM_BOOTSTRAP_ENABLED', 'false');
    vi.stubEnv('CLAUDE_PLUGIN_ROOT', '');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('AC-17 FR-26: gains SubagentStart and the Bash guard, carries no commandWindows, and matches the snapshot', async () => {
    const content = await renderCodexHooks();
    const hooks = (
      JSON.parse(content) as {
        hooks: Record<string, Array<{ matcher?: string; hooks: Array<{ command: string }> }>>;
      }
    ).hooks;
    expect(hooks.SubagentStart?.[0]?.hooks[0]?.command).toBe(
      `node "${FIXED_HOME}/hooks/stage-agent-start.mjs" codex-cli`,
    );
    expect(hooks.PreToolUse?.find((group) => group.matcher === 'Bash')?.hooks[0]?.command).toBe(
      `node "${FIXED_HOME}/hooks/stage-agent-write-guard.mjs" codex-cli`,
    );
    expect(content).not.toContain('commandWindows');
    expect(content).toMatchSnapshot();
  });
});
