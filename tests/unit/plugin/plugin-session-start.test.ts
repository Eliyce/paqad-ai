import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { execa } from 'execa';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  CODEX_NOT_SET_UP_LINE,
  CODEX_RESTART_LINE,
  CODEX_UPDATE_ARGS,
  __test,
  codexActiveLine,
  runCodexPluginSessionStart,
  runPluginSessionStart,
  HOME_STAGE_AGENTS,
} from '../../../runtime/hooks/plugin-session-start.mjs';
import { HIGH_TABLE_AGENTS, MANDATORY_STAGE_AGENTS } from '@/stage-isolation/stage-agents.js';

const { compareVersions, readPackageVersion, repointFrameworkLink, ensureBinOnPath } = __test;
const { ensureStablePluginRuntime, stableRuntimeHome, isNpmRuntime, isPluginCacheRuntime } = __test;

let root: string;

function makeRuntime(dir: string, version: string): string {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ version }), 'utf8');
  const runtime = join(dir, 'runtime');
  mkdirSync(runtime, { recursive: true });
  return runtime;
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'paqad-plugin-session-'));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('compareVersions', () => {
  it('orders semantic versions and treats unparseable parts as 0', () => {
    expect(compareVersions('2.0.0', '1.9.9')).toBe(1);
    expect(compareVersions('1.0.0', '1.0.1')).toBe(-1);
    expect(compareVersions('1.2.3', '1.2.3')).toBe(0);
    expect(compareVersions('1.95.1', '1.95')).toBe(1);
  });
});

describe('readPackageVersion', () => {
  it('reads the version or returns null when absent/malformed', () => {
    const dir = join(root, 'pkg');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ version: '3.1.4' }), 'utf8');
    expect(readPackageVersion(dir)).toBe('3.1.4');
    expect(readPackageVersion(join(root, 'nope'))).toBeNull();
  });
});

describe('repointFrameworkLink', () => {
  function env(home: string): NodeJS.ProcessEnv {
    return { PAQAD_FRAMEWORK_HOME: home } as NodeJS.ProcessEnv;
  }

  it('creates the link when it is missing', () => {
    const pluginRuntime = makeRuntime(join(root, 'plugin'), '2.0.0');
    const home = join(root, 'current');
    repointFrameworkLink(pluginRuntime, env(home));
    expect(readlinkSync(home)).toBe(pluginRuntime);
  });

  it('re-points a dangling link', () => {
    const pluginRuntime = makeRuntime(join(root, 'plugin'), '2.0.0');
    const home = join(root, 'current');
    symlinkSync(join(root, 'gone', 'runtime'), home);
    repointFrameworkLink(pluginRuntime, env(home));
    expect(readlinkSync(home)).toBe(pluginRuntime);
  });

  it('leaves an OLDER npm copy in place — never takes over a working npm install', () => {
    const pluginRuntime = makeRuntime(join(root, 'plugin'), '2.0.0');
    const npmRuntime = makeRuntime(join(root, 'npm', 'node_modules', 'paqad-ai'), '1.0.0');
    const home = join(root, 'current');
    symlinkSync(npmRuntime, home);
    repointFrameworkLink(pluginRuntime, env(home));
    expect(readlinkSync(home)).toBe(npmRuntime);
  });

  it('leaves a NEWER npm copy in place', () => {
    const pluginRuntime = makeRuntime(join(root, 'plugin'), '2.0.0');
    const npmRuntime = makeRuntime(join(root, 'npm', 'node_modules', 'paqad-ai'), '3.0.0');
    const home = join(root, 'current');
    symlinkSync(npmRuntime, home);
    repointFrameworkLink(pluginRuntime, env(home));
    expect(readlinkSync(home)).toBe(npmRuntime);
  });

  it('leaves a link already pointing at the plugin runtime', () => {
    const pluginRuntime = makeRuntime(join(root, 'plugin'), '2.0.0');
    const home = join(root, 'current');
    symlinkSync(pluginRuntime, home);
    repointFrameworkLink(pluginRuntime, env(home));
    expect(readlinkSync(home)).toBe(pluginRuntime);
  });

  it('never replaces a real directory', () => {
    const pluginRuntime = makeRuntime(join(root, 'plugin'), '2.0.0');
    const home = join(root, 'current');
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, 'keep.txt'), 'mine', 'utf8');
    repointFrameworkLink(pluginRuntime, env(home));
    expect(lstatSync(home).isDirectory()).toBe(true);
    expect(lstatSync(home).isSymbolicLink()).toBe(false);
    expect(readFileSync(join(home, 'keep.txt'), 'utf8')).toBe('mine');
  });
});

describe('ensureBinOnPath', () => {
  it('chmods the launcher and prepends its dir to CLAUDE_ENV_FILE PATH', () => {
    const pluginRuntime = makeRuntime(join(root, 'plugin'), '2.0.0');
    const binDir = join(pluginRuntime, 'claude-plugin', 'bin');
    mkdirSync(binDir, { recursive: true });
    const launcher = join(binDir, 'paqad-ai');
    writeFileSync(launcher, '#!/bin/sh\n', { mode: 0o644 });
    const envFile = join(root, 'env');
    writeFileSync(envFile, '', 'utf8');

    ensureBinOnPath(pluginRuntime, {
      CLAUDE_ENV_FILE: envFile,
      PATH: '/usr/bin',
    } as NodeJS.ProcessEnv);

    const line = readFileSync(envFile, 'utf8');
    expect(line).toContain(`PATH=${binDir}`);
    expect(line).toContain('/usr/bin');
    expect(line.startsWith('export ')).toBe(false);
    if (process.platform !== 'win32') {
      expect(statSync(launcher).mode & 0o777).toBe(0o755);
    }
  });

  it('does nothing harmful when CLAUDE_ENV_FILE is unset', () => {
    const pluginRuntime = makeRuntime(join(root, 'plugin'), '2.0.0');
    const binDir = join(pluginRuntime, 'claude-plugin', 'bin');
    mkdirSync(binDir, { recursive: true });
    writeFileSync(join(binDir, 'paqad-ai'), '#!/bin/sh\n', { mode: 0o644 });
    expect(() =>
      ensureBinOnPath(pluginRuntime, { PATH: '/usr/bin' } as NodeJS.ProcessEnv),
    ).not.toThrow();
  });
});

describe('one-copy handshake', () => {
  const {
    paqadHookScriptPath,
    hasLiveNpmHookLines,
    projectClaudeSettingsPaths,
    anyLiveNpmHookLines,
    removeDeadNpmHookLines,
    removeHomeStageAgents,
  } = __test;

  function settings(dir: string, commands: string[]): string {
    const path = join(dir, 'settings.json');
    writeFileSync(
      path,
      JSON.stringify({
        hooks: {
          PreToolUse: [{ matcher: '*', hooks: commands.map((command) => ({ command })) }],
        },
      }),
    );
    return path;
  }

  it('paqadHookScriptPath extracts a paqad .mjs path and ignores non-paqad commands', () => {
    expect(paqadHookScriptPath('node "/x/hooks/paqad/agent-entry-gate.mjs"')).toBe(
      '/x/hooks/paqad/agent-entry-gate.mjs',
    );
    expect(paqadHookScriptPath('node "/x/other.mjs"')).toBeNull();
    expect(paqadHookScriptPath('echo hi')).toBeNull();
  });

  it('hasLiveNpmHookLines is true only when a paqad hook script still exists', () => {
    const live = join(root, 'live.paqad.mjs');
    writeFileSync(live, '');
    expect(hasLiveNpmHookLines(settings(root, [`node "${live}"`]))).toBe(true);
    expect(hasLiveNpmHookLines(settings(root, [`node "${join(root, 'gone.paqad.mjs')}"`]))).toBe(
      false,
    );
    expect(hasLiveNpmHookLines(join(root, 'missing.json'))).toBe(false);
  });

  it('removeDeadNpmHookLines prunes dangling paqad hooks but keeps live + non-paqad ones', () => {
    const live = join(root, 'keep.paqad.mjs');
    writeFileSync(live, '');
    const path = settings(root, [
      `node "${live}"`,
      `node "${join(root, 'dead.paqad.mjs')}"`,
      'echo not-paqad',
    ]);
    removeDeadNpmHookLines(path);
    const after = JSON.parse(readFileSync(path, 'utf8')) as {
      hooks: { PreToolUse: { hooks: { command: string }[] }[] };
    };
    const commands = after.hooks.PreToolUse[0].hooks.map((h) => h.command);
    expect(commands).toContain(`node "${live}"`);
    expect(commands).toContain('echo not-paqad');
    expect(commands.some((c) => c.includes('dead.paqad.mjs'))).toBe(false);
  });

  it('AC-60: the list of agent files to remove from the home folder matches the code', () => {
    const names = [...MANDATORY_STAGE_AGENTS, ...HIGH_TABLE_AGENTS].map(
      (def) => `${def.agentName}.md`,
    );
    expect([...HOME_STAGE_AGENTS].sort()).toEqual(names.sort());
  });

  it('AC-12: removeHomeStageAgents deletes the eight paqad agent files, High Table included', () => {
    const agentsDir = join(root, 'agents');
    mkdirSync(agentsDir, { recursive: true });
    const paqad = [
      'paqad-planning.md',
      'paqad-review.md',
      'paqad-expert.md',
      'paqad-improver.md',
      'paqad-chief-architect.md',
    ];
    for (const name of [...paqad, 'keep-me.md']) {
      writeFileSync(join(agentsDir, name), '');
    }
    removeHomeStageAgents(agentsDir);
    for (const name of paqad) expect(existsSync(join(agentsDir, name))).toBe(false);
    expect(existsSync(join(agentsDir, 'keep-me.md'))).toBe(true);
  });

  function pluginEnv(overrides: Record<string, string> = {}): NodeJS.ProcessEnv {
    const pluginRoot = join(root, 'plugin');
    mkdirSync(join(pluginRoot, 'runtime', 'claude-plugin', 'bin'), { recursive: true });
    writeFileSync(join(pluginRoot, 'package.json'), JSON.stringify({ version: '2.0.0' }));
    writeFileSync(join(pluginRoot, 'runtime', 'claude-plugin', 'bin', 'paqad-ai'), '#!/bin/sh\n');
    const projectRoot = join(root, 'project');
    mkdirSync(join(projectRoot, '.paqad'), { recursive: true });
    writeFileSync(join(projectRoot, '.paqad', 'framework-path.txt'), '~/.paqad-ai/current');
    const configDir = join(root, 'claude-config');
    mkdirSync(configDir, { recursive: true });
    return {
      CLAUDE_PLUGIN_ROOT: pluginRoot,
      PAQAD_FRAMEWORK_HOME: join(root, 'current'),
      CLAUDE_PROJECT_DIR: projectRoot,
      CLAUDE_CONFIG_DIR: configDir,
      ...overrides,
    } as NodeJS.ProcessEnv;
  }

  it('reports a plugin-source migration tick with the plugin CLI', () => {
    const env = pluginEnv();
    const calls: unknown[] = [];
    runPluginSessionStart(
      env,
      { session_id: 's-tick', cwd: env.CLAUDE_PROJECT_DIR },
      { tick: (args: unknown) => calls.push(args) },
    );
    expect(calls).toEqual([
      {
        source: 'plugin',
        sessionId: 's-tick',
        cliPath: join(env.CLAUDE_PLUGIN_ROOT as string, 'dist', 'cli', 'index.js'),
        env,
      },
    ]);
  });

  it('spawns no config view and writes nothing under docs/instructions/workflows/', () => {
    const env = pluginEnv();
    const projectRoot = env.CLAUDE_PROJECT_DIR as string;
    writeFileSync(
      join(projectRoot, '.paqad', 'project-profile.yaml'),
      'active_capabilities:\n  - coding\n',
    );
    const calls: unknown[] = [];
    runPluginSessionStart(
      env,
      { session_id: 's-no-view', cwd: projectRoot },
      { tick: () => {}, viewRefresh: (args: unknown) => calls.push(args) },
    );
    expect(calls).toEqual([]);
    expect(
      readFileSync(join(__dirname, '../../../runtime/hooks/plugin-session-start.mjs'), 'utf8'),
    ).not.toMatch(/'config',\s*'view'|view-refresh/);
    expect(existsSync(join(projectRoot, 'docs', 'instructions', 'workflows'))).toBe(false);
  });

  it('ticks even in a project that was never onboarded (a plugin-only machine still confirms)', () => {
    const env = pluginEnv({ CLAUDE_PROJECT_DIR: join(root, 'not-onboarded') });
    mkdirSync(env.CLAUDE_PROJECT_DIR as string, { recursive: true });
    const calls: unknown[] = [];
    runPluginSessionStart(env, undefined, { tick: (args: unknown) => calls.push(args) });
    expect(calls).toHaveLength(1);
  });

  it('claims the session (writes the marker) when no live npm hook lines exist', () => {
    const env = pluginEnv();
    runPluginSessionStart(env, { session_id: 's1', cwd: env.CLAUDE_PROJECT_DIR });
    const marker = join(
      env.CLAUDE_PROJECT_DIR as string,
      '.paqad',
      'session',
      'plugin-active.d',
      's1',
    );
    expect(existsSync(marker)).toBe(true);
  });

  it('a second plugin root in a claimed session does no project work', () => {
    const envFile = join(root, 'session-env');
    const env = pluginEnv({ CLAUDE_ENV_FILE: envFile });
    const first = join(root, 'first-root');
    mkdirSync(first, { recursive: true });
    const dir = join(env.CLAUDE_PROJECT_DIR as string, '.paqad', 'session', 'plugin-active.d');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'sTwo'), JSON.stringify({ at: 'now', root: first }));
    runPluginSessionStart(env, { session_id: 'sTwo', cwd: env.CLAUDE_PROJECT_DIR });
    expect(JSON.parse(readFileSync(join(dir, 'sTwo'), 'utf8')).root).toBe(first);
    expect(existsSync(envFile)).toBe(false);
    runPluginSessionStart(
      { ...env, CLAUDE_PLUGIN_ROOT: first },
      { session_id: 'sTwo', cwd: env.CLAUDE_PROJECT_DIR },
    );
    expect(existsSync(envFile)).toBe(true);
  });

  it('claims the session in a plugin-only project whose settings carry no paqad hook', () => {
    const env = pluginEnv({ CLAUDE_PLUGIN_DATA: join(root, 'plugin-data') });
    const projectSettings = join(env.CLAUDE_PROJECT_DIR as string, '.claude', 'settings.json');
    mkdirSync(join(env.CLAUDE_PROJECT_DIR as string, '.claude'), { recursive: true });
    writeFileSync(projectSettings, JSON.stringify({ attribution: { commit: '', pr: '' } }));
    runPluginSessionStart(env, { session_id: 'sOnly', cwd: env.CLAUDE_PROJECT_DIR });
    const marker = join(
      env.CLAUDE_PROJECT_DIR as string,
      '.paqad',
      'session',
      'plugin-active.d',
      'sOnly',
    );
    expect(existsSync(marker)).toBe(true);
    expect(readlinkSync(env.PAQAD_FRAMEWORK_HOME as string)).toBe(
      join(root, 'plugin-data', 'runtime', 'runtime'),
    );
  });

  it('stays passive (no marker) when a live npm hook is still wired', () => {
    const env = pluginEnv();
    const live = join(root, 'live2.paqad.mjs');
    writeFileSync(live, '');
    settings(env.CLAUDE_CONFIG_DIR as string, [`node "${live}"`]);
    runPluginSessionStart(env, { session_id: 's2', cwd: env.CLAUDE_PROJECT_DIR });
    const marker = join(
      env.CLAUDE_PROJECT_DIR as string,
      '.paqad',
      'session',
      'plugin-active.d',
      's2',
    );
    expect(existsSync(marker)).toBe(false);
  });

  function projectClaudeSettings(projectRoot: string, file: string, commands: string[]): string {
    const dir = join(projectRoot, '.claude');
    mkdirSync(dir, { recursive: true });
    const path = join(dir, file);
    writeFileSync(
      path,
      JSON.stringify({
        hooks: {
          PreToolUse: [{ matcher: '*', hooks: commands.map((command) => ({ command })) }],
        },
      }),
    );
    return path;
  }

  it('projectClaudeSettingsPaths returns the project settings.json and settings.local.json', () => {
    const projectRoot = join(root, 'p');
    expect(projectClaudeSettingsPaths(projectRoot)).toEqual([
      join(projectRoot, '.claude', 'settings.json'),
      join(projectRoot, '.claude', 'settings.local.json'),
    ]);
  });

  it('anyLiveNpmHookLines is true when ANY listed settings file wires a live paqad hook', () => {
    const live = join(root, 'any-live.paqad.mjs');
    writeFileSync(live, '');
    mkdirSync(join(root, 'user'), { recursive: true });
    const userSettings = settings(join(root, 'user'), []);
    mkdirSync(join(root, 'proj'), { recursive: true });
    const projSettings = projectClaudeSettings(join(root, 'proj'), 'settings.json', [
      `node "${live}"`,
    ]);
    expect(anyLiveNpmHookLines([userSettings, projSettings])).toBe(true);
    expect(anyLiveNpmHookLines([userSettings])).toBe(false);
    expect(anyLiveNpmHookLines([join(root, 'none.json')])).toBe(false);
  });

  it('stays passive when the live npm hook is wired in the PROJECT settings only (Gap 2)', () => {
    const env = pluginEnv();
    const live = join(root, 'proj-live.paqad.mjs');
    writeFileSync(live, '');
    projectClaudeSettings(env.CLAUDE_PROJECT_DIR as string, 'settings.json', [`node "${live}"`]);
    runPluginSessionStart(env, { session_id: 's3', cwd: env.CLAUDE_PROJECT_DIR });
    const marker = join(
      env.CLAUDE_PROJECT_DIR as string,
      '.paqad',
      'session',
      'plugin-active.d',
      's3',
    );
    expect(existsSync(marker)).toBe(false);
  });

  it('stays passive when the live npm hook is wired in project settings.local.json (Gap 2)', () => {
    const env = pluginEnv();
    const live = join(root, 'proj-local-live.paqad.mjs');
    writeFileSync(live, '');
    projectClaudeSettings(env.CLAUDE_PROJECT_DIR as string, 'settings.local.json', [
      `node "${live}"`,
    ]);
    runPluginSessionStart(env, { session_id: 's4', cwd: env.CLAUDE_PROJECT_DIR });
    const marker = join(
      env.CLAUDE_PROJECT_DIR as string,
      '.paqad',
      'session',
      'plugin-active.d',
      's4',
    );
    expect(existsSync(marker)).toBe(false);
  });

  it('claims the session when NO live npm hook is wired in user OR project settings', () => {
    const env = pluginEnv();
    projectClaudeSettings(env.CLAUDE_PROJECT_DIR as string, 'settings.json', ['echo hi']);
    runPluginSessionStart(env, { session_id: 's5', cwd: env.CLAUDE_PROJECT_DIR });
    const marker = join(
      env.CLAUDE_PROJECT_DIR as string,
      '.paqad',
      'session',
      'plugin-active.d',
      's5',
    );
    expect(existsSync(marker)).toBe(true);
  });
});

describe('version refresh', () => {
  const { shouldRefreshVersion, frameworkVersionTxtVersion, maybeRefreshVersion } = __test;

  function pluginRoot(version: string): string {
    const dir = join(root, 'plugin');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ version }));
    return dir;
  }

  function projectWithVersion(version: string | null): string {
    const proj = join(root, 'project');
    mkdirSync(join(proj, '.paqad'), { recursive: true });
    if (version !== null) {
      writeFileSync(
        join(proj, '.paqad', 'framework-version.txt'),
        `version=${version}\nupdated_at=1970-01-01T00:00:00Z\n`,
      );
    }
    return proj;
  }

  it('shouldRefreshVersion only upgrades, never downgrades', () => {
    expect(shouldRefreshVersion('2.0.0', '1.0.0')).toBe(true);
    expect(shouldRefreshVersion('2.0.0', '2.0.0')).toBe(false);
    expect(shouldRefreshVersion('2.0.0', '3.0.0')).toBe(false);
    expect(shouldRefreshVersion('2.0.0', null)).toBe(true);
    expect(shouldRefreshVersion(null, '1.0.0')).toBe(false);
  });

  it('frameworkVersionTxtVersion reads the recorded version, or null when absent', () => {
    expect(frameworkVersionTxtVersion(projectWithVersion('1.2.3'))).toBe('1.2.3');
    expect(frameworkVersionTxtVersion(join(root, 'nope'))).toBeNull();
  });

  it('starts a background update when the plugin is newer, writing the lock', () => {
    const run = vi.fn();
    const proj = projectWithVersion('1.0.0');
    expect(maybeRefreshVersion(pluginRoot('2.0.0'), proj, { runUpdate: run, now: () => 0 })).toBe(
      'started',
    );
    expect(run).toHaveBeenCalledOnce();
    expect(existsSync(join(proj, '.paqad', 'locks', 'update.lock'))).toBe(true);
  });

  it('does nothing when the recorded version is current or newer', () => {
    const run = vi.fn();
    expect(
      maybeRefreshVersion(pluginRoot('2.0.0'), projectWithVersion('2.0.0'), { runUpdate: run }),
    ).toBe('current');
    expect(
      maybeRefreshVersion(pluginRoot('2.0.0'), projectWithVersion('3.0.0'), { runUpdate: run }),
    ).toBe('current');
    expect(run).not.toHaveBeenCalled();
  });

  it('FR-24: the Claude refresh passes no extra update arguments', () => {
    const run = vi.fn();
    const proj = projectWithVersion('1.0.0');
    const pr = pluginRoot('2.0.0');
    maybeRefreshVersion(pr, proj, { runUpdate: run, now: () => 0 });
    expect(run).toHaveBeenCalledWith(pr, proj, []);
  });

  it('throttles a second refresh while the lock is fresh', () => {
    const run = vi.fn();
    const proj = projectWithVersion('1.0.0');
    const pr = pluginRoot('2.0.0');
    maybeRefreshVersion(pr, proj, { runUpdate: run, now: () => 1000 });
    expect(maybeRefreshVersion(pr, proj, { runUpdate: run, now: () => 2000 })).toBe('throttled');
    expect(run).toHaveBeenCalledOnce();
  });
});

describe('stable link location + self-heal', () => {
  function env(home, data) {
    return { PAQAD_FRAMEWORK_HOME: home, CLAUDE_PLUGIN_DATA: data } as NodeJS.ProcessEnv;
  }

  it('classifies npm vs plugin-cache runtimes', () => {
    expect(isNpmRuntime('/x/node_modules/paqad-ai/runtime')).toBe(true);
    expect(isNpmRuntime('/x/plugins/cache/eliyce/paqad/1.0.0/runtime')).toBe(false);
    expect(isPluginCacheRuntime('/x/plugins/cache/eliyce/paqad/1.0.0/runtime')).toBe(true);
    expect(isPluginCacheRuntime('/x/node_modules/paqad-ai/runtime')).toBe(false);
  });

  it('stableRuntimeHome is CLAUDE_PLUGIN_DATA/runtime, or null when unset', () => {
    expect(stableRuntimeHome({ CLAUDE_PLUGIN_DATA: '/d' } as NodeJS.ProcessEnv)).toBe(
      join('/d', 'runtime'),
    );
    expect(stableRuntimeHome({} as NodeJS.ProcessEnv)).toBeNull();
  });

  it('ensureStablePluginRuntime copies the plugin into CLAUDE_PLUGIN_DATA/runtime', () => {
    const pluginRuntime = makeRuntime(join(root, 'plugin'), '1.0.0');
    const data = join(root, 'data');
    const stable = ensureStablePluginRuntime(pluginRuntime, { CLAUDE_PLUGIN_DATA: data });
    expect(stable).toBe(join(data, 'runtime', 'runtime'));
    expect(lstatSync(join(data, 'runtime')).isSymbolicLink()).toBe(false);
    expect(readFileSync(join(data, 'runtime', 'version'), 'utf8').trim()).toBe('1.0.0');
  });

  it('fills a MISSING link at the stable location (not the version-specific cache)', () => {
    const pluginRuntime = makeRuntime(
      join(root, 'plugins', 'cache', 'eliyce', 'paqad', '1.0.0'),
      '1.0.0',
    );
    const home = join(root, 'current');
    const data = join(root, 'data');
    repointFrameworkLink(pluginRuntime, env(home, data));
    expect(readlinkSync(home)).toBe(join(data, 'runtime', 'runtime'));
    expect(readlinkSync(home)).not.toContain(join('cache', 'eliyce'));
  });

  it('self-heals after the plugin cache version is removed (link does not dangle)', () => {
    const v1 = makeRuntime(join(root, 'plugins', 'cache', 'eliyce', 'paqad', '1.0.0'), '1.0.0');
    const home = join(root, 'current');
    const data = join(root, 'data');
    repointFrameworkLink(v1, env(home, data));
    expect(existsSync(home)).toBe(true);
    rmSync(join(root, 'plugins', 'cache', 'eliyce', 'paqad', '1.0.0'), {
      recursive: true,
      force: true,
    });
    expect(existsSync(home)).toBe(true);
    const v2 = makeRuntime(join(root, 'plugins', 'cache', 'eliyce', 'paqad', '1.1.0'), '1.1.0');
    repointFrameworkLink(v2, env(home, data));
    expect(existsSync(home)).toBe(true);
    expect(readFileSync(join(data, 'runtime', 'version'), 'utf8').trim()).toBe('1.1.0');
  });
});

describe('runPluginSessionStart in a project that was never onboarded', () => {
  it('writes no <project>/.paqad/ marker but still runs global PATH setup', () => {
    const pluginRoot = join(root, 'plugin');
    mkdirSync(join(pluginRoot, 'runtime', 'claude-plugin', 'bin'), { recursive: true });
    writeFileSync(join(pluginRoot, 'package.json'), JSON.stringify({ version: '2.0.0' }));
    writeFileSync(join(pluginRoot, 'runtime', 'claude-plugin', 'bin', 'paqad-ai'), '#!/bin/sh\n');
    const projectRoot = join(root, 'pristine');
    mkdirSync(projectRoot, { recursive: true });
    const envFile = join(root, 'env-file');
    writeFileSync(envFile, '');
    runPluginSessionStart(
      {
        CLAUDE_PLUGIN_ROOT: pluginRoot,
        PAQAD_FRAMEWORK_HOME: join(root, 'current'),
        CLAUDE_PROJECT_DIR: projectRoot,
        CLAUDE_CONFIG_DIR: join(root, 'cfg'),
        CLAUDE_ENV_FILE: envFile,
      } as NodeJS.ProcessEnv,
      { session_id: 'sNo', cwd: projectRoot },
    );
    expect(existsSync(join(projectRoot, '.paqad'))).toBe(false);
    expect(readFileSync(envFile, 'utf8')).toContain('PATH=');
  });
});

describe('plugin-session-start.mjs entry guard is realpath-safe', () => {
  function onboardedPluginRoot(dir) {
    const pluginRoot = join(dir, 'plugin');
    mkdirSync(join(pluginRoot, 'runtime', 'claude-plugin', 'bin'), { recursive: true });
    writeFileSync(join(pluginRoot, 'package.json'), JSON.stringify({ version: '2.0.0' }));
    const launcher = join(pluginRoot, 'runtime', 'claude-plugin', 'bin', 'paqad-ai');
    writeFileSync(launcher, '#!/bin/sh\n');
    chmodSync(launcher, 0o644);
    const projectRoot = join(dir, 'project');
    mkdirSync(join(projectRoot, '.paqad'), { recursive: true });
    writeFileSync(join(projectRoot, '.paqad', 'framework-path.txt'), '~/.paqad-ai/current');
    return { pluginRoot, projectRoot, launcher };
  }

  async function runFromScriptRoot(scriptRoot, dir) {
    const { pluginRoot, projectRoot, launcher } = onboardedPluginRoot(dir);
    const envFile = join(dir, 'env-file');
    writeFileSync(envFile, '');
    const result = await execa(
      process.execPath,
      [join(scriptRoot, 'runtime', 'hooks', 'plugin-session-start.mjs')],
      {
        reject: false,
        input: JSON.stringify({
          session_id: 'sEG',
          cwd: projectRoot,
          hook_event_name: 'SessionStart',
          source: 'startup',
        }),
        env: {
          ...process.env,
          HOME: join(dir, 'home'),
          USERPROFILE: join(dir, 'home'),
          CLAUDE_PLUGIN_ROOT: pluginRoot,
          PAQAD_FRAMEWORK_HOME: join(dir, 'current'),
          CLAUDE_PROJECT_DIR: projectRoot,
          CLAUDE_CONFIG_DIR: join(dir, 'cfg'),
          CLAUDE_PLUGIN_DATA: join(dir, 'data'),
          CLAUDE_ENV_FILE: envFile,
        } as NodeJS.ProcessEnv,
      },
    );
    return { result, envFile, launcher };
  }

  it('runs its main block through a SYMLINKED script path (PATH line + executable launcher)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'paqad-eg-sym-'));
    try {
      const link = join(dir, 'repo-link');
      symlinkSync(process.cwd(), link);
      const { result, envFile, launcher } = await runFromScriptRoot(link, dir);
      expect(result.exitCode).toBe(0);
      expect(readFileSync(envFile, 'utf8')).toContain('PATH=');
      if (process.platform !== 'win32') {
        expect(statSync(launcher).mode & 0o111).not.toBe(0);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('runs its main block through a script path containing a SPACE', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'paqad eg space-'));
    try {
      const link = join(dir, 'repo link');
      symlinkSync(process.cwd(), link);
      const { result, envFile, launcher } = await runFromScriptRoot(link, dir);
      expect(result.exitCode).toBe(0);
      expect(readFileSync(envFile, 'utf8')).toContain('PATH=');
      if (process.platform !== 'win32') {
        expect(statSync(launcher).mode & 0o111).not.toBe(0);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('plugin-seen marker', () => {
  const { writePluginSeen, pluginSeenPath } = __test;

  it('records version, timestamp and root at ~/.paqad-ai/plugin-seen.json', () => {
    const pluginRoot = join(root, 'plugin');
    mkdirSync(pluginRoot, { recursive: true });
    writeFileSync(join(pluginRoot, 'package.json'), JSON.stringify({ version: '1.96.1' }));
    const env = { PAQAD_FRAMEWORK_HOME: join(root, 'current') };
    writePluginSeen(pluginRoot, env);
    const seen = JSON.parse(readFileSync(pluginSeenPath(env), 'utf8'));
    expect(seen.version).toBe('1.96.1');
    expect(seen.root).toBe(pluginRoot);
    expect(typeof seen.at).toBe('string');
  });
});

describe('the plugin and runtime version line', () => {
  function onboarded(runtimeVersion: string | null): { project: string; plugin: string } {
    const project = join(root, 'project');
    mkdirSync(join(project, '.paqad'), { recursive: true });
    const plugin = join(root, 'plugin');
    makeRuntime(plugin, '1.2.0');
    const install = join(root, 'install');
    const runtime =
      runtimeVersion === null
        ? join(root, 'gone', 'runtime')
        : makeRuntime(install, runtimeVersion);
    writeFileSync(join(project, '.paqad/framework-path.txt'), `${runtime}\n`);
    return { project, plugin };
  }

  function start(project: string, plugin: string): string[] {
    const printed: string[] = [];
    runPluginSessionStart(
      {
        CLAUDE_PLUGIN_ROOT: plugin,
        CLAUDE_PROJECT_DIR: project,
        PAQAD_FRAMEWORK_HOME: join(root, 'current'),
        CLAUDE_CONFIG_DIR: join(root, 'claude'),
        HOME: root,
      } as NodeJS.ProcessEnv,
      { session_id: 'ses_version', cwd: project },
      { tick: () => {}, print: (line: string) => printed.push(line) },
    );
    return printed;
  }

  it('prints the same line from the SessionStart payload Claude Code really sends', () => {
    const { project, plugin } = onboarded('1.1.0');
    const live = JSON.parse(
      readFileSync(join(process.cwd(), 'tests/fixtures/hooks/claude/session-start.json'), 'utf8'),
    ) as Record<string, unknown>;
    const printed: string[] = [];
    runPluginSessionStart(
      {
        CLAUDE_PLUGIN_ROOT: plugin,
        CLAUDE_PROJECT_DIR: project,
        PAQAD_FRAMEWORK_HOME: join(root, 'current'),
        CLAUDE_CONFIG_DIR: join(root, 'claude'),
        HOME: root,
      } as NodeJS.ProcessEnv,
      { ...live, cwd: project },
      { tick: () => {}, print: (line: string) => printed.push(line) },
    );
    expect(printed).toEqual([
      'paqad: plugin 1.2.0 and runtime 1.1.0 differ; run `paqad-ai update`',
    ]);
  });

  it('AC-63: prints and logs one line when the versions differ, and blocks nothing', () => {
    const { project, plugin } = onboarded('1.1.0');
    const line = 'paqad: plugin 1.2.0 and runtime 1.1.0 differ; run `paqad-ai update`';
    expect(start(project, plugin)).toEqual([line]);
    expect(readFileSync(join(project, '.paqad/logs/hooks.log'), 'utf8')).toContain(line);
  });

  it('says nothing when they match, or when a version cannot be read', () => {
    const same = onboarded('1.2.0');
    expect(start(same.project, same.plugin)).toEqual([]);
    rmSync(join(root, 'install'), { recursive: true, force: true });
    const unread = onboarded(null);
    expect(
      start(unread.project, unread.plugin).filter((line) => !line.startsWith('Checks are off')),
    ).toEqual([]);
  });
});

describe('the plugin SessionStart on codex-cli', () => {
  const GUARD = join(process.cwd(), 'runtime/hooks/stage-agent-write-guard.mjs');
  const loadRefresh = () => import('@/stage-isolation/project-refresh.js');

  function codexProject(state: 'onboarded' | 'journey' | 'none' = 'onboarded'): {
    project: string;
    plugin: string;
  } {
    const project = join(root, 'project');
    mkdirSync(project, { recursive: true });
    if (state === 'onboarded') {
      mkdirSync(join(project, '.paqad'), { recursive: true });
      writeFileSync(join(project, '.paqad/framework-path.txt'), '~/.paqad-ai/current\n');
    }
    if (state === 'journey') {
      mkdirSync(join(project, '.paqad/onboarding'), { recursive: true });
      writeFileSync(join(project, '.paqad/onboarding/journey.json'), '{}');
    }
    const plugin = join(root, 'plugin');
    makeRuntime(plugin, '2.0.0');
    return { project, plugin };
  }

  function codexEnv(project: string, plugin: string, extra: Record<string, string> = {}) {
    return {
      PLUGIN_ROOT: plugin,
      CLAUDE_PLUGIN_ROOT: plugin,
      PAQAD_PROJECT_ROOT: project,
      PAQAD_FRAMEWORK_HOME: join(root, 'current'),
      CLAUDE_CONFIG_DIR: join(root, 'claude'),
      HOME: root,
      ...extra,
    } as NodeJS.ProcessEnv;
  }

  async function start(
    project: string,
    plugin: string,
    options: { session?: string; onPath?: boolean; env?: Record<string, string> } = {},
  ): Promise<string[]> {
    const printed: string[] = [];
    await runCodexPluginSessionStart(
      codexEnv(project, plugin, options.env),
      { session_id: options.session ?? 's-codex', cwd: project, source: 'startup' },
      {
        loadRefresh,
        onPath: () => options.onPath ?? true,
        print: (line: string) => printed.push(line),
        runUpdate: () => {},
      },
    );
    return printed;
  }

  const tomls = (project: string) =>
    existsSync(join(project, '.codex/agents'))
      ? readdirSync(join(project, '.codex/agents')).filter((name) => name.endsWith('.toml'))
      : [];

  it('AC-10 AC-14 FR-21 FR-22: writes 13 agents and the recipes, says the active line, and says restart only when it creates agents', async () => {
    const { project, plugin } = codexProject();
    expect(await start(project, plugin)).toEqual([
      codexActiveLine('2.0.0'),
      CODEX_RESTART_LINE,
      'Checks are off: paqad missing. Install or turn on the paqad plugin, or run paqad-ai join, then start a new session.',
    ]);
    expect(tomls(project)).toHaveLength(17);
    expect(existsSync(join(project, '.agents/skills/paqad-planning-recipe/SKILL.md'))).toBe(true);
    expect(codexActiveLine('2.0.0')).toBe('paqad 2.0.0 hooks are active in this Codex session.');
    expect(await start(project, plugin)).toEqual([codexActiveLine('2.0.0')]);
    writeFileSync(join(project, '.codex/agents/paqad-review.toml'), 'name = "stale"\n');
    expect(await start(project, plugin)).toEqual([codexActiveLine('2.0.0')]);
    expect(readFileSync(join(project, '.codex/agents/paqad-review.toml'), 'utf8')).toContain(
      'name = "paqad-review"',
    );
  });

  it('FR-20: a project with an onboarding journey in progress gets the agents too', async () => {
    const { project, plugin } = codexProject('journey');
    await start(project, plugin);
    expect(tomls(project)).toHaveLength(17);
  });

  it('AC-13 FR-19: a project not set up gets only the hint and nothing written; a disabled project gets nothing', async () => {
    const { project, plugin } = codexProject('none');
    expect(await start(project, plugin)).toEqual([CODEX_NOT_SET_UP_LINE]);
    expect(CODEX_NOT_SET_UP_LINE).toBe(
      "paqad is installed but this project isn't set up for paqad yet. Run paqad-ai onboard to set it up.",
    );
    expect(readdirSync(project)).toEqual([]);
    rmSync(project, { recursive: true, force: true });
    const disabled = codexProject();
    const printed = await start(disabled.project, disabled.plugin, {
      env: { PAQAD_DISABLED: '1' },
    });
    expect(printed).toEqual([]);
    expect(readdirSync(disabled.project)).toEqual(['.paqad']);
    expect(readdirSync(join(disabled.project, '.paqad'))).toEqual(['framework-path.txt']);
  });

  it('AC-12 FR-35: the PATH line appears once per session with the real plugin root quoted, and never when paqad-ai resolves', async () => {
    const { project, plugin } = codexProject();
    const line = `paqad-ai isn't on PATH in this Codex session. Run it as node "${join(plugin, 'dist', 'cli', 'index.js')}".`;
    expect(await start(project, plugin, { onPath: false })).toContain(line);
    expect(await start(project, plugin, { onPath: false })).not.toContain(line);
    expect(await start(project, plugin, { onPath: false, session: 's-other' })).toContain(line);
    const onPathRun = await start(project, plugin, { onPath: true, session: 's-third' });
    expect(onPathRun.some((printed) => printed.includes('PATH'))).toBe(false);
  });

  it('AC-15 FR-24 FR-25: removes the npm route paqad entries from .codex/hooks.json, keeps the user entry, claims the session, and an npm hook steps aside', async () => {
    const { project, plugin } = codexProject();
    mkdirSync(join(project, '.codex'), { recursive: true });
    const npm = (file: string) => `node "${join(root, '.paqad-ai/current/hooks', file)}"`;
    writeFileSync(
      join(project, '.codex/hooks.json'),
      JSON.stringify({
        hooks: {
          PreToolUse: [
            {
              matcher: '^apply_patch$',
              hooks: [{ type: 'command', command: npm('agent-entry-gate.mjs') }],
            },
            { matcher: 'Bash', hooks: [{ type: 'command', command: 'echo user-hook' }] },
          ],
          Stop: [
            {
              hooks: [
                { type: 'command', command: npm('verification-completion.mjs') + ' codex-cli' },
              ],
            },
          ],
        },
        other: true,
      }),
    );
    await start(project, plugin, { session: 's-both' });
    const after = JSON.parse(readFileSync(join(project, '.codex/hooks.json'), 'utf8'));
    expect(after).toEqual({
      hooks: {
        PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo user-hook' }] }],
      },
      other: true,
    });
    expect(existsSync(join(project, '.paqad/session/plugin-active.d/s-both'))).toBe(true);
    const npmHook = await execa('node', [GUARD, 'codex-cli'], {
      reject: false,
      input: JSON.stringify({
        session_id: 's-both',
        cwd: project,
        agent_type: 'paqad-review',
        agent_id: 'a1',
        tool_name: 'Bash',
        tool_input: { command: 'echo x >> README.md' },
      }),
      env: { PAQAD_HOOK_ROUTE: '', CLAUDE_PLUGIN_ROOT: '', PLUGIN_ROOT: '' },
    });
    expect(npmHook.exitCode).toBe(0);
  });

  it('AC-15 FR-24: keeps a user hook whose script name contains paqad, and removes only paqad runtime hooks', async () => {
    const { project, plugin } = codexProject();
    mkdirSync(join(project, '.codex'), { recursive: true });
    const userTool = `node "${join(root, 'tools', 'paqad-notify.mjs')}"`;
    const userHooksDir = `node "${join(root, 'my-paqad', 'hooks', 'paqad-notify.mjs')}"`;
    const npmGate = `node "${join(root, '.paqad-ai/current/hooks', 'capability-gate.mjs')}" completion codex-cli`;
    writeFileSync(
      join(project, '.codex/hooks.json'),
      JSON.stringify({
        hooks: {
          Stop: [
            {
              hooks: [
                { type: 'command', command: userTool },
                { type: 'command', command: npmGate },
                { type: 'command', command: userHooksDir },
              ],
            },
          ],
        },
      }),
    );
    await start(project, plugin, { session: 's-user-paqad' });
    const after = JSON.parse(readFileSync(join(project, '.codex/hooks.json'), 'utf8'));
    expect(after.hooks.Stop[0].hooks.map((hk: { command: string }) => hk.command)).toEqual([
      userTool,
      userHooksDir,
    ]);
    const { isPaqadRuntimeHookCommand } = __test;
    expect(isPaqadRuntimeHookCommand(npmGate)).toBe(true);
    expect(
      isPaqadRuntimeHookCommand('node "D:\\tools\\.paqad-ai\\current\\hooks\\stage-writer.mjs"'),
    ).toBe(true);
    expect(isPaqadRuntimeHookCommand(userTool)).toBe(false);
    expect(isPaqadRuntimeHookCommand(userHooksDir)).toBe(false);
  });

  it('AC-15 FR-24: the Codex background update leaves .codex/hooks.json to the plugin', async () => {
    const { project, plugin } = codexProject();
    const runUpdate = vi.fn();
    await runCodexPluginSessionStart(
      codexEnv(project, plugin),
      { session_id: 's-update', cwd: project, source: 'startup' },
      { loadRefresh, onPath: () => true, print: () => {}, runUpdate },
    );
    expect(runUpdate).toHaveBeenCalledWith(plugin, project, ['--codex-plugin']);
    expect(CODEX_UPDATE_ARGS).toEqual(['--codex-plugin']);
  });

  it('FR-24: never takes the passive stand-down on Codex, even with live npm Claude hook lines', async () => {
    const { project, plugin } = codexProject();
    const script = join(root, 'npm', '.paqad-ai', 'hooks', 'agent-entry-gate.mjs');
    mkdirSync(join(script, '..'), { recursive: true });
    writeFileSync(script, '');
    mkdirSync(join(root, 'claude'), { recursive: true });
    writeFileSync(
      join(root, 'claude', 'settings.json'),
      JSON.stringify({ hooks: { PreToolUse: [{ hooks: [{ command: `node "${script}"` }] }] } }),
    );
    await start(project, plugin, { session: 's-passive' });
    expect(existsSync(join(project, '.paqad/session/plugin-active.d/s-passive'))).toBe(true);
    expect(tomls(project)).toHaveLength(17);
  });

  it('FR-18: skips the Claude-only steps (PATH env line, Claude settings cleanup, home agents)', async () => {
    const { project, plugin } = codexProject();
    const envFile = join(root, 'env-file');
    writeFileSync(envFile, '');
    const homeAgent = join(root, 'claude', 'agents', 'paqad-planning.md');
    mkdirSync(join(homeAgent, '..'), { recursive: true });
    writeFileSync(homeAgent, 'mine');
    await start(project, plugin, { env: { CLAUDE_ENV_FILE: envFile } });
    expect(readFileSync(envFile, 'utf8')).toBe('');
    expect(readFileSync(homeAgent, 'utf8')).toBe('mine');
  });

  it('AC-16 FR-23: keeps a live same-version link and repoints a different version or a dead target', async () => {
    const { project, plugin } = codexProject();
    const home = join(root, 'current');
    const cached = (version: string) =>
      makeRuntime(join(root, 'claude', 'plugins', 'cache', 'paqad', version), version);
    const same = cached('2.0.0');
    symlinkSync(same, home);
    await start(project, plugin);
    expect(readlinkSync(home)).toBe(same);
    repointFrameworkLink(join(plugin, 'runtime'), {
      PAQAD_FRAMEWORK_HOME: home,
    } as NodeJS.ProcessEnv);
    expect(readlinkSync(home)).toBe(join(plugin, 'runtime'));
    rmSync(home);
    symlinkSync(cached('1.0.0'), home);
    await start(project, plugin);
    expect(readlinkSync(home)).toBe(join(plugin, 'runtime'));
    rmSync(home);
    symlinkSync(join(root, 'gone', 'runtime'), home);
    await start(project, plugin);
    expect(readlinkSync(home)).toBe(join(plugin, 'runtime'));
  });

  it('FR-18: takes the plugin root from PLUGIN_ROOT when CLAUDE_PLUGIN_ROOT is absent, and does nothing with neither', async () => {
    const { project, plugin } = codexProject();
    const printed: string[] = [];
    const deps = {
      loadRefresh,
      onPath: () => true,
      print: (line: string) => printed.push(line),
      runUpdate: () => {},
    };
    await runCodexPluginSessionStart(
      { ...codexEnv(project, plugin), CLAUDE_PLUGIN_ROOT: '' },
      { session_id: 's-root', cwd: project },
      deps,
    );
    expect(printed[0]).toBe(codexActiveLine('2.0.0'));
    printed.length = 0;
    await runCodexPluginSessionStart(
      { ...codexEnv(project, plugin), CLAUDE_PLUGIN_ROOT: '', PLUGIN_ROOT: '' },
      { session_id: 's-none', cwd: project },
      deps,
    );
    expect(printed).toEqual([]);
  });
});

describe('plugin-session-start.mjs run by Codex', () => {
  const built = existsSync(join(process.cwd(), 'dist/stage-isolation/project-refresh.js'));

  it.skipIf(!built)(
    'FR-18 AC-10: with argv codex-cli and only PLUGIN_ROOT set, writes the agents and prints plain context lines',
    async () => {
      const dir = mkdtempSync(join(tmpdir(), 'paqad-codex-entry-'));
      try {
        const plugin = join(dir, 'plugin');
        mkdirSync(plugin, { recursive: true });
        writeFileSync(join(plugin, 'package.json'), JSON.stringify({ version: '3.0.0' }));
        const project = join(dir, 'project');
        mkdirSync(join(project, '.paqad'), { recursive: true });
        writeFileSync(join(project, '.paqad', 'framework-path.txt'), '~/.paqad-ai/current');
        const result = await execa(
          process.execPath,
          [join(process.cwd(), 'runtime/hooks/plugin-session-start.mjs'), 'codex-cli'],
          {
            reject: false,
            input: JSON.stringify({
              session_id: 'sCodex',
              cwd: project,
              hook_event_name: 'SessionStart',
              source: 'startup',
            }),
            env: {
              PATH: process.env.PATH ?? '',
              HOME: join(dir, 'home'),
              PLUGIN_ROOT: plugin,
              PAQAD_FRAMEWORK_HOME: join(dir, 'current'),
              PAQAD_PROJECT_ROOT: project,
            },
            extendEnv: false,
          },
        );
        expect(result.exitCode).toBe(0);
        expect(result.stdout.split('\n')[0]).toBe(
          'paqad 3.0.0 hooks are active in this Codex session.',
        );
        expect(result.stdout).toContain(CODEX_RESTART_LINE);
        expect(
          readdirSync(join(project, '.codex/agents')).filter((n) => n.endsWith('.toml')),
        ).toHaveLength(17);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});
