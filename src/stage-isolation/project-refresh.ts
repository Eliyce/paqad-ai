import { lstatSync, mkdirSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { join, relative, isAbsolute } from 'node:path';

import { enabledAdapters } from '@/authoring/paths.js';
import {
  agentsIgnoreLines,
  folderIgnoreIsSymlink,
  writeFolderIgnoreBlock,
} from '@/onboarding/gitignore-writer.js';
import {
  PROJECT_AGENTS_DIR,
  syncProjectStageAgents,
  writeBySwap,
  type ProjectAgentSync,
} from '@/onboarding/stage-agent-migration.js';
import { resolveStageAgentSettings } from '@/core/framework-config.js';
import { readFileNoFollow } from '@/core/fs/read-no-follow.js';
import { isOnPath } from '@/rule-scripts/execute.js';

import { agentBranding, DEFAULT_AGENT_BRANDING, renderStageAgentFiles } from './agent-writer.js';
import { syncCodexRecipes } from './recipe-install.js';
import { recipeRoot } from './recipes.js';

const CLAUDE_ADAPTER = 'claude-code';

export function refreshProjectAgents(projectRoot: string): ProjectAgentSync {
  const folder = join(projectRoot, PROJECT_AGENTS_DIR);
  const ignoreIsLink = folderIgnoreIsSymlink(folder);
  const sync = syncProjectStageAgents(projectRoot);
  writeFolderIgnoreBlock(folder, projectAgentsIgnoreLines(projectRoot, folder, '.md'));
  return ignoreIsLink
    ? { ...sync, symlinks: [...sync.symlinks, `${PROJECT_AGENTS_DIR}/.gitignore`] }
    : sync;
}

export interface ProjectRefresh {
  agents: ProjectAgentSync | null;
  recipes: string[];
  symlinks: string[];
}

export function refreshPaqadProjectFiles(projectRoot: string): ProjectRefresh {
  const agents = enabledAdapters(projectRoot).includes(CLAUDE_ADAPTER)
    ? refreshProjectAgents(projectRoot)
    : null;
  const recipes = syncCodexRecipes(projectRoot);
  return {
    agents,
    recipes: recipes.written,
    symlinks: [...(agents?.symlinks ?? []), ...recipes.symlinks],
  };
}

export const CODEX_AGENTS_DIR = '.codex/agents';

const CODEX_ADAPTER = 'codex-cli';

const CODEX_AGENT_FILE = /^paqad-[a-z0-9-]+\.toml$/u;

export function isCodexAgentFile(name: string, prefix?: string): boolean {
  if (CODEX_AGENT_FILE.test(name)) return true;
  return prefix !== undefined && name.startsWith(prefix) && /^[a-z0-9-]+\.toml$/u.test(name);
}

/** The agents ignore block, keeping the old paqad- line while such files remain (AGT-4). */
export function projectAgentsIgnoreLines(
  projectRoot: string,
  folder: string,
  extension: string,
): string[] {
  const prefix = agentBranding(projectRoot).agentPrefix;
  let oldRemain: boolean;
  try {
    oldRemain = readdirSync(folder).some(
      (name) => name.startsWith(DEFAULT_AGENT_BRANDING.agentPrefix) && name.endsWith(extension),
    );
  } catch {
    oldRemain = false;
  }
  return agentsIgnoreLines(prefix, oldRemain);
}

export type OnPath = (bin: string) => boolean;

function quotedRoot(pluginRoot: string): string {
  return [...pluginRoot]
    .filter((char) => char !== '"' && char.charCodeAt(0) > 0x1f && char.charCodeAt(0) !== 0x7f)
    .join('');
}

export function codexCliCommand(pluginRoot: string): string {
  return `node "${join(quotedRoot(pluginRoot), 'dist', 'cli', 'index.js')}"`;
}

export function codexPaqadAiNotice(pluginRoot: string, onPath: OnPath = isOnPath): string | null {
  if (onPath('paqad-ai')) return null;
  return `paqad-ai isn't on PATH in this Codex session. Run it as ${codexCliCommand(pluginRoot)}.`;
}

export interface CodexPluginRefreshOptions {
  pluginRoot?: string;
  onPath?: OnPath;
}

export interface CodexPluginRefresh {
  written: string[];
  created: string[];
  removed: string[];
  symlinks: string[];
  failed: string[];
  recipes: string[];
}

function isLink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

function insideProject(projectRoot: string, path: string): boolean {
  try {
    const rel = relative(realpathSync(projectRoot), realpathSync(path));
    return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
  } catch {
    return false;
  }
}

function codexAgentsFolder(projectRoot: string, result: CodexPluginRefresh): string | null {
  const codexDir = join(projectRoot, '.codex');
  const folder = join(projectRoot, CODEX_AGENTS_DIR);
  for (const [path, rel] of [
    [codexDir, '.codex'],
    [folder, CODEX_AGENTS_DIR],
  ] as const) {
    if (isLink(path)) {
      result.symlinks.push(rel);
      return null;
    }
  }
  try {
    mkdirSync(folder, { recursive: true });
  } catch {
    result.failed.push(CODEX_AGENTS_DIR);
    return null;
  }
  if (!insideProject(projectRoot, folder)) {
    result.symlinks.push(CODEX_AGENTS_DIR);
    return null;
  }
  return folder;
}

function writeCodexAgent(
  folder: string,
  name: string,
  content: string,
  result: CodexPluginRefresh,
): void {
  const rel = `${CODEX_AGENTS_DIR}/${name}`;
  const target = join(folder, name);
  const read = readFileNoFollow(target);
  if (read.kind === 'symlink') {
    result.symlinks.push(rel);
    return;
  }
  if (read.kind === 'other') {
    result.failed.push(rel);
    return;
  }
  if (read.kind === 'file' && read.text === content) return;
  try {
    writeBySwap(target, content);
  } catch {
    result.failed.push(rel);
    return;
  }
  result.written.push(rel);
  if (read.kind === 'missing') result.created.push(rel);
}

function removeStaleCodexAgents(
  folder: string,
  wanted: ReadonlySet<string>,
  result: CodexPluginRefresh,
): void {
  let entries;
  try {
    entries = readdirSync(folder, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (!entry.isFile() || !isCodexAgentFile(entry.name) || wanted.has(entry.name)) continue;
    try {
      rmSync(join(folder, entry.name), { force: true });
      result.removed.push(`${CODEX_AGENTS_DIR}/${entry.name}`);
    } catch {
      result.failed.push(`${CODEX_AGENTS_DIR}/${entry.name}`);
    }
  }
}

export function refreshCodexPluginProjectFiles(
  projectRoot: string,
  options: CodexPluginRefreshOptions = {},
): CodexPluginRefresh {
  const result: CodexPluginRefresh = {
    written: [],
    created: [],
    removed: [],
    symlinks: [],
    failed: [],
    recipes: [],
  };
  const folder = codexAgentsFolder(projectRoot, result);
  if (folder !== null) {
    try {
      if (folderIgnoreIsSymlink(folder)) result.symlinks.push(`${CODEX_AGENTS_DIR}/.gitignore`);
      else writeFolderIgnoreBlock(folder, projectAgentsIgnoreLines(projectRoot, folder, '.toml'));
    } catch {
      result.failed.push(`${CODEX_AGENTS_DIR}/.gitignore`);
    }
    const onPath = options.onPath ?? isOnPath;
    const paqadCommand =
      options.pluginRoot !== undefined && !onPath('paqad-ai')
        ? codexCliCommand(options.pluginRoot)
        : undefined;
    const branding = agentBranding(projectRoot);
    const rendered = renderStageAgentFiles(
      CODEX_ADAPTER,
      resolveStageAgentSettings(projectRoot),
      paqadCommand === undefined ? { branding } : { paqadCommand, branding },
    ).filter((agent) => isCodexAgentFile(agent.name, branding.agentPrefix));
    for (const agent of rendered) writeCodexAgent(folder, agent.name, agent.content, result);
    removeStaleCodexAgents(folder, new Set(rendered.map((agent) => agent.name)), result);
  }
  try {
    const recipes = syncCodexRecipes(projectRoot, recipeRoot(), { always: true });
    result.recipes = recipes.written;
    result.symlinks.push(...recipes.symlinks);
  } catch {
    result.failed.push('.agents/skills');
  }
  return result;
}
