import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { tomlMultilineSafe } from '@/stage-isolation/agent-writer.js';
import { RECIPE_NAMES } from '@/stage-isolation/recipes.js';
import {
  codexCliCommand,
  codexPaqadAiNotice,
  isCodexAgentFile,
  refreshCodexPluginProjectFiles,
} from '@/stage-isolation/project-refresh.js';

const roots: string[] = [];
afterEach(() => {
  while (roots.length > 0) {
    const root = roots.pop()!;
    try {
      chmodSync(join(root, '.codex', 'agents'), 0o755);
    } catch {}
    rmSync(root, { recursive: true, force: true });
  }
});

function project(): string {
  const root = mkdtempSync(join(tmpdir(), 'paqad-codex-refresh-'));
  roots.push(root);
  mkdirSync(join(root, '.paqad'), { recursive: true });
  writeFileSync(join(root, '.paqad', 'framework-path.txt'), '~/.paqad-ai/current\n');
  return root;
}

const onPath = () => true;
const agentsDir = (root: string) => join(root, '.codex', 'agents');
const agents = (root: string) =>
  readdirSync(agentsDir(root))
    .filter((name) => name.endsWith('.toml'))
    .sort();

describe('refreshCodexPluginProjectFiles', () => {
  it('AC-10 FR-16: a fresh project gets 13 agents, the ignore block and the recipes; a rerun rewrites only changed files', () => {
    const root = project();
    const first = refreshCodexPluginProjectFiles(root, { onPath });
    expect(agents(root)).toHaveLength(13);
    expect(first.created).toHaveLength(13);
    expect(readFileSync(join(agentsDir(root), '.gitignore'), 'utf8')).toContain('paqad-*');
    for (const name of RECIPE_NAMES) {
      expect(existsSync(join(root, '.agents/skills', name, 'SKILL.md'))).toBe(true);
    }
    const second = refreshCodexPluginProjectFiles(root, { onPath });
    expect(second.written).toEqual([]);
    expect(second.created).toEqual([]);
    writeFileSync(join(agentsDir(root), 'paqad-review.toml'), 'name = "old"\n');
    const third = refreshCodexPluginProjectFiles(root, { onPath });
    expect(third.written).toEqual(['.codex/agents/paqad-review.toml']);
    expect(third.created).toEqual([]);
  });

  it('AC-9 INV-4: removes a stale paqad agent, leaves every other file alone and writes the ignore block once', () => {
    const root = project();
    mkdirSync(agentsDir(root), { recursive: true });
    writeFileSync(join(agentsDir(root), 'paqad-old.toml'), 'name = "paqad-old"\n');
    writeFileSync(join(agentsDir(root), 'mine.toml'), 'name = "mine"\n');
    writeFileSync(join(agentsDir(root), 'paqad-notes.md'), 'notes\n');
    writeFileSync(join(agentsDir(root), '.gitignore'), 'local-only\n');
    refreshCodexPluginProjectFiles(root, { onPath });
    const second = refreshCodexPluginProjectFiles(root, { onPath });
    expect(existsSync(join(agentsDir(root), 'paqad-old.toml'))).toBe(false);
    expect(second.removed).toEqual([]);
    expect(readFileSync(join(agentsDir(root), 'mine.toml'), 'utf8')).toBe('name = "mine"\n');
    expect(readFileSync(join(agentsDir(root), 'paqad-notes.md'), 'utf8')).toBe('notes\n');
    const ignore = readFileSync(join(agentsDir(root), '.gitignore'), 'utf8');
    expect(ignore).toContain('local-only');
    expect(ignore.split('\n').filter((line) => line === 'paqad-*')).toHaveLength(1);
    expect(isCodexAgentFile('paqad-old.toml')).toBe(true);
    expect(isCodexAgentFile('mine.toml')).toBe(false);
    expect(isCodexAgentFile('paqad-notes.md')).toBe(false);
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'AC-9: a read-only .codex/agents folder does not throw',
    () => {
      const root = project();
      mkdirSync(agentsDir(root), { recursive: true });
      chmodSync(agentsDir(root), 0o555);
      const result = refreshCodexPluginProjectFiles(root, { onPath });
      expect(result.written).toEqual([]);
      expect(result.failed.length).toBeGreaterThan(0);
    },
  );

  it.skipIf(process.platform === 'win32')(
    'INV-5: never writes through a symlinked .codex/agents folder or a symlinked agent file',
    () => {
      const root = project();
      const outside = mkdtempSync(join(tmpdir(), 'paqad-codex-outside-'));
      roots.push(outside);
      mkdirSync(join(root, '.codex'), { recursive: true });
      symlinkSync(outside, agentsDir(root));
      const linked = refreshCodexPluginProjectFiles(root, { onPath });
      expect(linked.symlinks).toContain('.codex/agents');
      expect(readdirSync(outside)).toEqual([]);

      const other = project();
      mkdirSync(agentsDir(other), { recursive: true });
      const target = join(outside, 'target.toml');
      writeFileSync(target, 'keep\n');
      symlinkSync(target, join(agentsDir(other), 'paqad-review.toml'));
      const result = refreshCodexPluginProjectFiles(other, { onPath });
      expect(result.symlinks).toContain('.codex/agents/paqad-review.toml');
      expect(readFileSync(target, 'utf8')).toBe('keep\n');
    },
  );

  it.skipIf(process.platform === 'win32')(
    'AC-11 NFR-3 AC-35: replaces an agent file by rename, so an open reader keeps the complete old file',
    () => {
      const root = project();
      refreshCodexPluginProjectFiles(root, { onPath });
      const path = join(agentsDir(root), 'paqad-planning.toml');
      const old = 'name = "paqad-planning"\nold = true\n';
      writeFileSync(path, old);
      const before = statSync(path).ino;
      const fd = openSync(path, 'r');
      try {
        refreshCodexPluginProjectFiles(root, { onPath });
        const buffer = Buffer.alloc(old.length + 16);
        const read = readSync(fd, buffer, 0, buffer.length, 0);
        expect(buffer.subarray(0, read).toString('utf8')).toBe(old);
      } finally {
        closeSync(fd);
      }
      expect(statSync(path).ino).not.toBe(before);
      expect(readFileSync(path, 'utf8')).toContain('developer_instructions = """');
      expect(readdirSync(agentsDir(root)).filter((name) => name.endsWith('.tmp'))).toEqual([]);
    },
  );

  it('FR-17 AC-35: renders the plugin CLI command into every agent when paqad-ai is not on PATH', () => {
    const root = project();
    const pluginRoot = join(root, 'plugin root');
    refreshCodexPluginProjectFiles(root, { pluginRoot, onPath: () => false });
    for (const name of agents(root)) {
      expect(readFileSync(join(agentsDir(root), name), 'utf8')).toContain(
        `run every \`paqad-ai\` command as \`${tomlMultilineSafe(codexCliCommand(pluginRoot))}\``,
      );
    }
  });
});

describe('codexPaqadAiNotice', () => {
  it('AC-12 FR-35 FR-36: says nothing when paqad-ai resolves, else one line with the quoted plugin root', () => {
    expect(codexPaqadAiNotice('/opt/plugin', () => true)).toBeNull();
    expect(codexPaqadAiNotice('/opt/plugin', () => false)).toBe(
      `paqad-ai isn't on PATH in this Codex session. Run it as node "${join('/opt/plugin', 'dist', 'cli', 'index.js')}".`,
    );
    expect(codexPaqadAiNotice('/opt/"evil"\nroot', () => false)).toBe(
      `paqad-ai isn't on PATH in this Codex session. Run it as node "${join('/opt/evilroot', 'dist', 'cli', 'index.js')}".`,
    );
  });
});
