import { execFileSync, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { PATHS } from '@/core/constants/paths.js';
import { skillCompletionFindings } from '@/authoring/completion.js';
import { renderStageAgentFiles } from '@/stage-isolation/agent-writer.js';
import { RECIPE_NAMES } from '@/stage-isolation/recipes.js';
import type { SessionLedgerRow } from '@/session-ledger/ledger.js';
import { CODEX_RECIPE_LINE, stageTurnsLine } from '@/stage-isolation/recipe-receipt.js';
import {
  isGeneratedRecipeFolder,
  syncCodexRecipes,
  writeCodexRecipes,
} from '@/stage-isolation/recipe-install.js';

const roots: string[] = [];

afterEach(() => {
  while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true });
});

function project(adapters: string[]): string {
  const root = mkdtempSync(join(tmpdir(), 'paqad-recipe-install-'));
  roots.push(root);
  const manifest = join(root, PATHS.ONBOARDING_MANIFEST);
  mkdirSync(join(manifest, '..'), { recursive: true });
  writeFileSync(
    manifest,
    JSON.stringify({ adapter: adapters[0], providers: adapters, generated_artifacts: [] }),
  );
  return root;
}

function ignored(root: string, path: string): boolean {
  return spawnSync('git', ['check-ignore', '-q', path], { cwd: root }).status === 0;
}

describe('the recipes on a Codex project', () => {
  it('writes six folders, ignores them, and leaves a project skill alone', () => {
    const root = project(['codex-cli']);
    execFileSync('git', ['init', '-q'], { cwd: root });
    expect(writeCodexRecipes(root)).toHaveLength(6);
    expect(existsSync(join(root, '.agents/skills/paqad-review-recipe/SKILL.md'))).toBe(true);
    for (const name of RECIPE_NAMES) {
      expect(ignored(root, `.agents/skills/${name}/SKILL.md`)).toBe(true);
    }
    mkdirSync(join(root, '.agents/skills/our-skill'));
    expect(ignored(root, '.agents/skills/our-skill/SKILL.md')).toBe(false);
  });

  it('keeps a project line in the ignore file across a second run', () => {
    const root = project(['codex-cli']);
    writeCodexRecipes(root);
    const file = join(root, '.agents/skills/.gitignore');
    writeFileSync(file, `/ours/\n${readFileSync(file, 'utf8')}`);
    writeCodexRecipes(root);
    const text = readFileSync(file, 'utf8');
    expect(text).toContain('/ours/');
    expect(text.match(/paqad-\*\//gu)).toHaveLength(1);
  });

  it('FR-89: skips a recipe the install lost, and keeps the copy the project has', () => {
    const root = project(['codex-cli']);
    writeCodexRecipes(root);
    const source = mkdtempSync(join(tmpdir(), 'paqad-recipe-source-'));
    roots.push(source);
    mkdirSync(join(source, 'paqad-planning-recipe'));
    writeFileSync(join(source, 'paqad-planning-recipe/SKILL.md'), 'kept\n');
    expect(writeCodexRecipes(root, source)).toEqual(['.agents/skills/paqad-planning-recipe']);
    expect(readFileSync(join(root, '.agents/skills/paqad-planning-recipe/SKILL.md'), 'utf8')).toBe(
      'kept\n',
    );
    expect(existsSync(join(root, '.agents/skills/paqad-review-recipe/SKILL.md'))).toBe(true);
  });

  it('replaces a recipe whole, so a file the new copy dropped does not stay behind', () => {
    const root = project(['codex-cli']);
    writeCodexRecipes(root);
    writeFileSync(join(root, '.agents/skills/paqad-planning-recipe/stale.md'), 'old\n');
    const source = mkdtempSync(join(tmpdir(), 'paqad-recipe-source-'));
    roots.push(source);
    mkdirSync(join(source, 'paqad-planning-recipe'));
    writeFileSync(join(source, 'paqad-planning-recipe/SKILL.md'), 'new\n');
    writeCodexRecipes(root, source);
    expect(readdirSync(join(root, '.agents/skills/paqad-planning-recipe'))).toEqual(['SKILL.md']);
  });

  it('leaves no staged folder behind, whether the recipe was copied or skipped', () => {
    const root = project(['codex-cli']);
    writeCodexRecipes(root);
    const source = mkdtempSync(join(tmpdir(), 'paqad-recipe-source-'));
    roots.push(source);
    mkdirSync(join(source, 'paqad-planning-recipe'));
    writeFileSync(join(source, 'paqad-planning-recipe/SKILL.md'), 'new\n');
    writeCodexRecipes(root, source);
    const names = readdirSync(join(root, '.agents/skills'));
    expect(names.filter((name) => name.includes('staged'))).toEqual([]);
    expect(names).toEqual(expect.arrayContaining([...RECIPE_NAMES]));
  });

  it('rethrows an ignore file it cannot read, instead of writing over it', () => {
    const root = project(['codex-cli']);
    mkdirSync(join(root, '.agents/skills/.gitignore'), { recursive: true });
    let code: unknown = null;
    try {
      writeCodexRecipes(root);
    } catch (error) {
      code = (error as NodeJS.ErrnoException).code;
    }
    expect(code).toBe('EISDIR');
  });

  it('writes nothing on a project without Codex', () => {
    const root = project(['claude-code']);
    expect(writeCodexRecipes(root)).toEqual([]);
    expect(existsSync(join(root, '.agents'))).toBe(false);
  });

  it('counts an unedited folder as generated, and an edited one as a skill change', () => {
    const root = project(['codex-cli']);
    writeCodexRecipes(root);
    const folder = '.agents/skills/paqad-review-recipe';
    expect(isGeneratedRecipeFolder(root, folder, 'paqad-review-recipe')).toBe(true);
    const input = {
      projectRoot: root,
      dirName: 'x-01JABCDEFGHJKMNPQRSTVWXYZ0',
      changedFiles: [`${folder}/SKILL.md`],
    };
    expect(skillCompletionFindings(input)).toEqual([]);
    writeFileSync(join(root, folder, 'SKILL.md'), 'edited');
    expect(isGeneratedRecipeFolder(root, folder, 'paqad-review-recipe')).toBe(false);
    expect(skillCompletionFindings(input)).toHaveLength(1);
  });

  it('adds the read-first line to the Codex render only, on stage agents only', () => {
    const codex = renderStageAgentFiles('codex-cli');
    expect(codex.find((agent) => agent.name === 'paqad-review.toml')?.content).toContain(
      'Read `.agents/skills/paqad-review-recipe/SKILL.md` first',
    );
    expect(codex.find((agent) => agent.name === 'paqad-expert.toml')?.content).not.toContain(
      '.agents/skills',
    );
    for (const agent of renderStageAgentFiles('claude-code')) {
      expect(agent.content).not.toContain('.agents/skills');
    }
    expect(CODEX_RECIPE_LINE).toContain('recipe read, not injected');
  });
});

describe('the turns line in the receipt', () => {
  const row = (stage: string, turns: number) =>
    ({
      kind: 'stage-agent',
      event_status: 'completed',
      stage,
      api_turns: turns,
    }) as unknown as SessionLedgerRow;

  it('AC-65: states turns against the budget and the baseline, summed across agents', () => {
    expect(stageTurnsLine([row('review', 20), row('review', 5), row('checks', 3)])).toBe(
      'Turns per stage: review 25 of 70 (was 44), checks 3 of 20 (was 10).',
    );
  });

  it('says nothing with no turns on record', () => {
    expect(stageTurnsLine([])).toBeNull();
  });
});

describe('the paqad- recipe names and the pattern block (FR-3, FR-5, FR-6)', () => {
  function legacy(root: string, name: string, skillMd: string | null): string {
    const folder = join(root, '.agents/skills', name);
    mkdirSync(folder, { recursive: true });
    if (skillMd !== null) writeFileSync(join(folder, 'SKILL.md'), skillMd);
    return folder;
  }

  it('AC-9: the skills .gitignore names no recipe or agent, only the paqad-*/ pattern', () => {
    const root = project(['codex-cli']);
    writeCodexRecipes(root);
    const text = readFileSync(join(root, '.agents/skills/.gitignore'), 'utf8');
    expect(text).toContain('paqad-*/');
    for (const name of RECIPE_NAMES) expect(text).not.toContain(name);
    expect(text).not.toMatch(/recipe\/|paqad-planning\b/u);
  });

  it('AC-8: replaces the old name-list block and keeps the team lines', () => {
    const root = project(['codex-cli']);
    mkdirSync(join(root, '.agents/skills'), { recursive: true });
    writeFileSync(
      join(root, '.agents/skills/.gitignore'),
      'ours/\n# paqad recipes: generated on each machine, kept out of git\n/planning-recipe/\n# end paqad recipes\n',
    );
    writeCodexRecipes(root);
    const text = readFileSync(join(root, '.agents/skills/.gitignore'), 'utf8');
    expect(text.startsWith('ours/\n')).toBe(true);
    expect(text).not.toContain('planning-recipe');
  });

  it('AC-10: deletes an old recipe folder only when the folder and SKILL.md names both match', () => {
    const root = project(['codex-cli']);
    const matching = legacy(root, 'planning-recipe', '---\nname: planning-recipe\n---\nold\n');
    const otherName = legacy(root, 'review-recipe', '---\nname: our-review\n---\nours\n');
    const noSkill = legacy(root, 'checks-recipe', null);
    const unrelated = legacy(root, 'my-recipe', '---\nname: my-recipe\n---\n');
    writeCodexRecipes(root);
    expect(existsSync(matching)).toBe(false);
    expect(existsSync(otherName)).toBe(true);
    expect(existsSync(noSkill)).toBe(true);
    expect(existsSync(unrelated)).toBe(true);
  });

  it('AC-11: leaves a team skill named paqad-house-style alone and writes the pattern block', () => {
    const root = project(['codex-cli']);
    const house = legacy(root, 'paqad-house-style', '---\nname: paqad-house-style\n---\nours\n');
    writeCodexRecipes(root);
    expect(readFileSync(join(house, 'SKILL.md'), 'utf8')).toBe(
      '---\nname: paqad-house-style\n---\nours\n',
    );
    expect(readFileSync(join(root, '.agents/skills/.gitignore'), 'utf8')).toContain('paqad-*/');
  });
});

describe('the recipe refresh writes only what differs (FR-12)', () => {
  it('AC-42: a second run on an unchanged project leaves every mtime unchanged', async () => {
    const { statSync } = await import('node:fs');
    const root = project(['codex-cli']);
    writeCodexRecipes(root);
    const skills = join(root, '.agents/skills');
    const stamp = () =>
      Object.fromEntries(
        readdirSync(skills).map((name) => [name, statSync(join(skills, name)).mtimeMs]),
      );
    const before = stamp();
    expect(writeCodexRecipes(root)).toEqual([]);
    expect(stamp()).toEqual(before);
  });
});

describe('#924 the recipes the Codex plugin writes', () => {
  it('FR-13: the always option writes the recipes in a project that never enabled codex-cli; the default stays gated', () => {
    const root = project(['claude-code']);
    expect(syncCodexRecipes(root).written).toEqual([]);
    expect(existsSync(join(root, '.agents/skills'))).toBe(false);
    const result = syncCodexRecipes(root, undefined, { always: true });
    expect(result.written).toHaveLength(6);
    for (const name of RECIPE_NAMES) {
      expect(existsSync(join(root, '.agents/skills', name, 'SKILL.md'))).toBe(true);
    }
    expect(readFileSync(join(root, '.agents/skills/.gitignore'), 'utf8')).toContain('paqad-*/');
    expect(syncCodexRecipes(root, undefined, { always: true }).written).toEqual([]);
  });
});
