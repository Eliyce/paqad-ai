import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

import {
  assembleOpenAIPlugin,
  assemblePlugin,
  escapeControlBytes,
  OPENAI_PLUGIN_MARKETPLACE,
  OPENAI_PLUGIN_README_NOTE,
  OPENAI_PLUGIN_README_TEAM,
  OPENAI_PLUGIN_REPO,
  parseAssembleArgs,
  NEVER_SHIPPED,
  PLUGIN_ENGINES,
  PLUGIN_MARKETPLACE,
  PLUGIN_PACKAGE_KEYS,
  PLUGIN_REPO,
} from '../../../scripts/assemble-plugin.mjs';
import {
  checkOpenAIPluginTree,
  checkPluginTree,
  runSelfImports,
} from '../../../scripts/check-plugin-tree.mjs';
import { maybeStartOptionalEngineInstall, OPTIONAL_ENGINES } from '@/core/optional-package.js';
import { __test as bootstrap } from '@/install/bootstrap.js';

const SCRIPT = resolve('scripts/assemble-plugin.mjs');
const dirs: string[] = [];

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function write(root: string, rel: string, text = 'x'): void {
  mkdirSync(join(root, rel, '..'), { recursive: true });
  writeFileSync(join(root, rel), text);
}

function writeEngine(root: string, name: string, version: string): void {
  write(root, `node_modules/${name}/package.json`, JSON.stringify({ name, version }));
}

function builtRepo(version = '1.99.4', pluginVersion = version): string {
  const root = tempDir('paqad-assemble-repo-');
  write(
    root,
    'package.json',
    JSON.stringify({
      name: 'paqad-ai',
      version,
      description: 'fixture',
      type: 'module',
      license: 'MIT',
      bin: { 'paqad-ai': './dist/cli/index.js' },
      files: ['dist'],
      main: './dist/index.js',
      scripts: { postinstall: 'node x.mjs' },
      dependencies: { '@huggingface/transformers': '^4.3.1', openai: '^7.43.0' },
      devDependencies: { vitest: '^5.0.0' },
      exports: {
        '.': { import: './dist/index.js', types: './dist/index.d.ts' },
        './cli': { import: './dist/cli/index.js', types: './dist/cli/index.d.ts' },
        './rule-scripts': {
          import: './dist/rule-scripts/index.js',
          types: './dist/rule-scripts/index.d.ts',
        },
      },
    }),
  );
  writeEngine(root, '@huggingface/transformers', '4.3.1');
  writeEngine(root, 'openai', '7.43.0');
  write(
    root,
    '.claude-plugin/plugin.json',
    JSON.stringify({ name: 'paqad', version: pluginVersion }),
  );
  write(root, 'dist/cli/index.js');
  write(root, 'dist/index.js', 'export const root = 1;\n');
  write(root, 'dist/rule-scripts/index.js', 'export const rules = 1;\n');
  write(root, 'runtime/base/skills/fixture/scripts/run.mjs', '');
  write(root, 'runtime/scripts/install-engine.mjs', '');
  write(root, 'runtime/hooks/agent-entry-gate.mjs');
  write(root, 'runtime/claude-plugin/hooks.json', '{}');
  write(root, 'runtime/claude-plugin/mod/register.tsx');
  write(root, 'runtime/claude-plugin/mod/register.test.ts');
  write(root, 'runtime/claude-plugin/mod/types/index.d.ts');
  write(root, 'runtime/claude-plugin/mod/test/world.ts');
  write(root, 'README.md');
  write(root, 'LICENSE');
  write(root, 'SECURITY.md');
  write(root, 'assets/icon.png');
  write(root, 'CHANGELOG.md');
  write(root, 'src/index.ts');
  write(root, 'tests/unit/a.test.ts');
  return root;
}

describe('scripts/assemble-plugin.mjs', () => {
  it('writes the plugin tree and nothing else', () => {
    const repoRoot = builtRepo();
    const outDir = join(tempDir('paqad-assemble-out-'), 'plugin');
    expect(assemblePlugin({ repoRoot, outDir })).toEqual({ version: '1.99.4', outDir });
    expect(readdirSync(outDir).sort()).toEqual(
      [
        '.claude-plugin',
        'LICENSE',
        'README.md',
        'SECURITY.md',
        'assets',
        'dist',
        'package.json',
        'runtime',
      ].sort(),
    );
    expect(existsSync(join(outDir, 'assets/icon.png'))).toBe(true);
    expect(readdirSync(join(outDir, '.claude-plugin')).sort()).toEqual([
      'marketplace.json',
      'plugin.json',
    ]);
    expect(existsSync(join(outDir, 'dist/cli/index.js'))).toBe(true);
    expect(existsSync(join(outDir, 'runtime/hooks/agent-entry-gate.mjs'))).toBe(true);
    expect(existsSync(join(outDir, 'runtime/claude-plugin/mod/register.tsx'))).toBe(true);
    expect(existsSync(join(outDir, 'runtime/claude-plugin/mod/types/index.d.ts'))).toBe(true);
    expect(existsSync(join(outDir, 'runtime/claude-plugin/mod/register.test.ts'))).toBe(false);
    expect(existsSync(join(outDir, 'runtime/claude-plugin/mod/test'))).toBe(false);
  });

  it('AC-1 leaves source maps and OS junk out of the plugin tree', () => {
    const repoRoot = builtRepo();
    write(repoRoot, 'dist/cli/index.js.map');
    write(repoRoot, 'dist/index.js.map');
    write(repoRoot, 'runtime/templates/.DS_Store');
    write(repoRoot, 'runtime/templates/Thumbs.db');
    write(repoRoot, 'runtime/templates/desktop.ini');
    write(repoRoot, 'runtime/__MACOSX/stray.md');
    const outDir = join(tempDir('paqad-assemble-out-'), 'plugin');
    assemblePlugin({ repoRoot, outDir });
    expect(existsSync(join(outDir, 'dist/cli/index.js'))).toBe(true);
    expect(existsSync(join(outDir, 'dist/cli/index.js.map'))).toBe(false);
    expect(existsSync(join(outDir, 'dist/index.js.map'))).toBe(false);
    expect(existsSync(join(outDir, 'runtime/templates/.DS_Store'))).toBe(false);
    expect(existsSync(join(outDir, 'runtime/templates/Thumbs.db'))).toBe(false);
    expect(existsSync(join(outDir, 'runtime/templates/desktop.ini'))).toBe(false);
    expect(existsSync(join(outDir, 'runtime/__MACOSX'))).toBe(false);
  });

  it('refuses a repository without the listing icon', () => {
    const repoRoot = builtRepo();
    rmSync(join(repoRoot, 'assets'), { recursive: true });
    expect(() => assemblePlugin({ repoRoot, outDir: tempDir('paqad-assemble-out-') })).toThrow(
      'assets/icon.png is missing. Run pnpm build first.',
    );
  });

  it('AC-2 keeps every file of the build under the directory limit of 5 MiB with no OS junk', () => {
    let repoRoot = resolve('.');
    const versionOf = (rel: string) =>
      (JSON.parse(readFileSync(join(repoRoot, rel), 'utf8')) as { version: string }).version;
    const built =
      existsSync(join(repoRoot, 'dist/cli/index.js')) &&
      versionOf('package.json') === versionOf('.claude-plugin/plugin.json');
    if (!built) {
      repoRoot = builtRepo();
      write(repoRoot, 'dist/cli/index.js.map', 'x'.repeat(6 * 1024 * 1024));
      write(repoRoot, 'runtime/templates/.DS_Store');
    }
    const outDir = join(tempDir('paqad-assemble-real-'), 'plugin');
    assemblePlugin({ repoRoot, outDir });
    const offenders: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (NEVER_SHIPPED.has(entry.name) || entry.name.endsWith('.map')) offenders.push(full);
        if (entry.isDirectory()) walk(full);
        else if (statSync(full).size > 5 * 1024 * 1024) offenders.push(full);
      }
    };
    walk(outDir);
    expect(offenders).toEqual([]);
  });

  it('AC-17 AC-18 AC-25: ships all 18 skills with their references and scripts, copy-docs included, under 5,000 files and 200 MB', () => {
    let repoRoot = resolve('.');
    const versionOf = (rel: string) =>
      (JSON.parse(readFileSync(join(repoRoot, rel), 'utf8')) as { version: string }).version;
    const built =
      existsSync(join(repoRoot, 'dist/cli/index.js')) &&
      versionOf('package.json') === versionOf('.claude-plugin/plugin.json');
    if (!built) {
      repoRoot = builtRepo();
      rmSync(join(repoRoot, 'runtime'), { recursive: true });
      cpSync(resolve('runtime'), join(repoRoot, 'runtime'), { recursive: true });
    }
    const outDir = join(tempDir('paqad-assemble-skills-'), 'plugin');
    assemblePlugin({ repoRoot, outDir });
    const skills = join(outDir, 'runtime/claude-plugin/skills');
    expect(readdirSync(skills).sort()).toEqual(
      [
        'ask',
        'check-tickets',
        'copy-docs',
        'dashboard',
        'decide-together',
        'discover',
        'get-connected',
        'ground-in-project',
        'join',
        'onboard',
        'plan-sprint',
        'post-tickets',
        'refine-ticket',
        'shape-idea',
        'size-work',
        'start',
        'understand-idea',
        'write-tickets',
      ].sort(),
    );
    for (const rel of [
      'ask/references/voice.md',
      'ask/scripts/check_onboarded.py',
      'discover/references/journey.md',
      'discover/assets/record-template.md',
      'write-tickets/assets/ticket-set.schema.json',
      'refine-ticket/scripts/check_readback.py',
      'start/SKILL.md',
      'copy-docs/scripts/plan_copy.py',
      'copy-docs/scripts/docs_stamp.py',
    ]) {
      expect(existsSync(join(skills, rel)), rel).toBe(true);
    }
    let files = 0;
    let bytes = 0;
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else {
          files += 1;
          bytes += statSync(full).size;
        }
      }
    };
    walk(outDir);
    expect(files).toBeLessThan(5000);
    expect(bytes).toBeLessThan(200 * 1024 * 1024);
  });

  it('keeps the clone history and removes everything an older publish left', () => {
    const repoRoot = builtRepo();
    const outDir = tempDir('paqad-assemble-clone-');
    write(outDir, '.git/HEAD', 'ref: refs/heads/main\n');
    write(outDir, 'old-file.txt');
    write(outDir, 'dist/stale.js');
    assemblePlugin({ repoRoot, outDir });
    expect(existsSync(join(outDir, '.git/HEAD'))).toBe(true);
    expect(existsSync(join(outDir, 'old-file.txt'))).toBe(false);
    expect(existsSync(join(outDir, 'dist/stale.js'))).toBe(false);
  });

  it('writes the eliyce marketplace with the paqad plugin at the root of the assembled tree', () => {
    const repoRoot = builtRepo();
    const outDir = tempDir('paqad-assemble-market-');
    write(outDir, '.git/HEAD', 'ref: refs/heads/main\n');
    write(outDir, '.claude-plugin/marketplace.json', '{"name":"stale"}');
    assemblePlugin({ repoRoot, outDir });
    const marketplace = JSON.parse(
      readFileSync(join(outDir, '.claude-plugin/marketplace.json'), 'utf8'),
    ) as { name: string; plugins: { name: string; source: unknown }[] };
    expect(marketplace).toEqual(PLUGIN_MARKETPLACE);
    expect(marketplace.name).toBe('eliyce');
    expect(marketplace.plugins).toHaveLength(1);
    expect(marketplace.plugins[0]!.name).toBe('paqad');
    expect(marketplace.plugins[0]!.source).toBe('./');
    expect(PLUGIN_REPO).toBe('Eliyce/paqad-claude-plugin');
  });

  it('refuses a plugin.json that the build did not stamp with the package version', () => {
    const repoRoot = builtRepo('1.99.4', '1.95.1');
    expect(() => assemblePlugin({ repoRoot, outDir: tempDir('paqad-assemble-out-') })).toThrow(
      'plugin.json is at 1.95.1 but package.json is at 1.99.4. Run pnpm build first.',
    );
  });

  it('refuses an unbuilt repository and an output folder that holds the repository', () => {
    const repoRoot = builtRepo();
    rmSync(join(repoRoot, 'dist'), { recursive: true });
    expect(() => assemblePlugin({ repoRoot, outDir: tempDir('paqad-assemble-out-') })).toThrow(
      'dist is missing. Run pnpm build first.',
    );
    const unversioned = builtRepo();
    write(unversioned, 'package.json', '{');
    expect(() => assemblePlugin({ repoRoot: unversioned, outDir: tempDir('out-') })).toThrow(
      'plugin.json is at 1.99.4 but package.json is at no version. Run pnpm build first.',
    );
    expect(() => assemblePlugin({ repoRoot, outDir: repoRoot })).toThrow(
      'The output folder must not hold the repository.',
    );
    expect(() => assemblePlugin({ repoRoot, outDir: join(repoRoot, '..') })).toThrow(
      'The output folder must not hold the repository.',
    );
  });

  it('runs from the command line and prints a usage line with no folder', () => {
    let failed = false;
    try {
      execFileSync(process.execPath, [SCRIPT], { stdio: 'pipe' });
    } catch (error) {
      failed = true;
      expect(String((error as { stderr?: Buffer }).stderr)).toContain(
        'Usage: node scripts/assemble-plugin.mjs <output folder, a clone of Eliyce/paqad-claude-plugin>',
      );
    }
    expect(failed).toBe(true);
  });
});

function builtHere(): boolean {
  const versionOf = (rel: string) =>
    (JSON.parse(readFileSync(resolve(rel), 'utf8')) as { version: string }).version;
  return (
    existsSync(resolve('dist/cli/index.js')) &&
    versionOf('package.json') === versionOf('.claude-plugin/plugin.json')
  );
}

describe('scripts/assemble-plugin.mjs — the generated package.json', () => {
  function assembledPackage(repoRoot: string): Record<string, unknown> {
    const outDir = join(tempDir('paqad-assemble-pkg-'), 'plugin');
    assemblePlugin({ repoRoot, outDir });
    return JSON.parse(readFileSync(join(outDir, 'package.json'), 'utf8')) as Record<
      string,
      unknown
    >;
  }

  function leavesOutputAlone(repoRoot: string, message: string): void {
    const outDir = tempDir('paqad-assemble-kept-');
    write(outDir, 'old-file.txt', 'kept');
    expect(() => assemblePlugin({ repoRoot, outDir })).toThrow(message);
    expect(readdirSync(outDir)).toEqual(['old-file.txt']);
    expect(readFileSync(join(outDir, 'old-file.txt'), 'utf8')).toBe('kept');
  }

  it('AC-11: has exactly the kept keys in order, with exact engine versions and nothing from the npm package', () => {
    const pkg = assembledPackage(builtRepo());
    expect(Object.keys(pkg)).toEqual(PLUGIN_PACKAGE_KEYS);
    expect(PLUGIN_PACKAGE_KEYS).toEqual([
      'name',
      'version',
      'description',
      'type',
      'license',
      'exports',
      'paqadEngines',
    ]);
    expect(pkg).toMatchObject({
      name: 'paqad-ai',
      version: '1.99.4',
      description: 'fixture',
      license: 'MIT',
    });
    expect(pkg.type).toBe('module');
    expect(pkg.paqadEngines).toEqual({ '@huggingface/transformers': '4.3.1', openai: '7.43.0' });
    for (const key of ['scripts', 'devDependencies', 'files', 'bin', 'dependencies', 'main']) {
      expect(pkg[key], key).toBeUndefined();
    }
  });

  it('AC-11: type is module even when the repo leaves it out', () => {
    const repoRoot = builtRepo();
    const repoPackage = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')) as Record<
      string,
      unknown
    >;
    delete repoPackage.type;
    write(repoRoot, 'package.json', JSON.stringify(repoPackage));
    expect(assembledPackage(repoRoot).type).toBe('module');
  });

  it('AC-11: refuses an engine whose installed version is not exact', () => {
    const repoRoot = builtRepo();
    writeEngine(repoRoot, '@huggingface/transformers', '4.3.1-beta.1');
    leavesOutputAlone(
      repoRoot,
      '@huggingface/transformers has version 4.3.1-beta.1, which is not an exact x.y.z version.',
    );
  });

  it.each(['@huggingface/transformers', 'openai'])(
    'AC-8: refuses a repo with %s missing and leaves the output folder as it was',
    (name) => {
      const repoRoot = builtRepo();
      rmSync(join(repoRoot, 'node_modules', name), { recursive: true });
      leavesOutputAlone(repoRoot, `${name} is not installed. Run pnpm install first.`);
    },
  );

  it('AC-8: reads the engines from the repo, not the working directory', () => {
    const repoRoot = builtRepo();
    writeEngine(repoRoot, 'openai', '1.2.3');
    expect((assembledPackage(repoRoot).paqadEngines as Record<string, string>).openai).toBe(
      '1.2.3',
    );
  });

  it.each([
    ['is absent from the repo', './dist/gone.js', null],
    ['sits outside the plugin tree', './src/index.js', 'src/index.js'],
    ['is left out of the tree', './dist/plugin/manifest-build.js', 'dist/plugin/manifest-build.js'],
  ])('AC-10: refuses an export whose target %s', (_label, target, present) => {
    const repoRoot = builtRepo();
    if (present) write(repoRoot, present);
    const repoPackage = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')) as Record<
      string,
      unknown
    >;
    repoPackage.exports = { '.': { import: target, types: './dist/index.d.ts' } };
    write(repoRoot, 'package.json', JSON.stringify(repoPackage));
    leavesOutputAlone(repoRoot, `${target} in exports is missing from the assembled tree.`);
  });

  it('AC-51: carries the ./schemas/* folder export when the folder ships, and refuses it when it does not', () => {
    const repoRoot = builtRepo();
    const repoPackage = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')) as {
      exports: Record<string, unknown>;
    };
    repoPackage.exports['./schemas/*'] = './runtime/schemas/read-surface/*';
    write(repoRoot, 'package.json', JSON.stringify(repoPackage));
    leavesOutputAlone(
      repoRoot,
      './runtime/schemas/read-surface/* in exports is missing from the assembled tree.',
    );
    write(repoRoot, 'runtime/schemas/read-surface/hud-snapshot.schema.json', '{}');
    const pkg = assembledPackage(repoRoot) as { exports: Record<string, unknown> };
    expect(pkg.exports['./schemas/*']).toBe('./runtime/schemas/read-surface/*');
  });

  it('AC-10: a types target needs no file, because the condition is dropped first', () => {
    const repoRoot = builtRepo();
    expect(existsSync(join(repoRoot, 'dist/index.d.ts'))).toBe(false);
    expect(() => assembledPackage(repoRoot)).not.toThrow();
  });

  it('AC-10: refuses a repo with no exports to carry', () => {
    const repoRoot = builtRepo();
    const repoPackage = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')) as Record<
      string,
      unknown
    >;
    delete repoPackage.exports;
    write(repoRoot, 'package.json', JSON.stringify(repoPackage));
    leavesOutputAlone(repoRoot, 'package.json has no exports to carry into the plugin.');
  });

  it('AC-12: PLUGIN_ENGINES equals OPTIONAL_ENGINES, so a drift cannot drop an engine', () => {
    expect([...PLUGIN_ENGINES]).toEqual([...OPTIONAL_ENGINES]);
  });

  it('AC-9: a shipped skill script imports both self-imports from the fixture tree, with no types condition', () => {
    const outDir = join(tempDir('paqad-assemble-self-'), 'plugin');
    assemblePlugin({ repoRoot: builtRepo(), outDir });
    expect(runSelfImports(outDir)).toContain('paqad-ai/rule-scripts');
    const pkg = JSON.parse(readFileSync(join(outDir, 'package.json'), 'utf8')) as {
      exports: unknown;
    };
    expect(JSON.stringify(pkg.exports)).not.toContain('types');
  });

  it.runIf(builtHere())(
    'AC-9: a shipped skill script imports both self-imports from the real tree',
    () => {
      const outDir = join(tempDir('paqad-assemble-self-real-'), 'plugin');
      assemblePlugin({ repoRoot: resolve('.'), outDir });
      expect(runSelfImports(outDir)).toContain('paqad-ai/rule-scripts');
      expect(existsSync(join(outDir, 'runtime/claude-plugin/mod/types/index.d.ts'))).toBe(true);
    },
    60_000,
  );

  it('AC-23: the install script is in the assembled tree and in the npm package', () => {
    const repoRoot = builtRepo();
    cpSync(resolve('runtime/scripts'), join(repoRoot, 'runtime/scripts'), { recursive: true });
    const outDir = join(tempDir('paqad-assemble-script-'), 'plugin');
    assemblePlugin({ repoRoot: builtHere() ? resolve('.') : repoRoot, outDir });
    expect(existsSync(join(outDir, 'runtime/scripts/install-engine.mjs'))).toBe(true);
    const pack = spawnSync('npm', ['pack', '--dry-run', '--ignore-scripts', '--json'], {
      cwd: resolve('.'),
      encoding: 'utf8',
      shell: process.platform === 'win32',
    });
    expect(pack.status).toBe(0);
    const [manifest] = JSON.parse(pack.stdout) as { files: { path: string }[] }[];
    expect(manifest!.files.map((file) => file.path.replace(/\\/g, '/'))).toContain(
      'runtime/scripts/install-engine.mjs',
    );
  }, 60_000);

  it('AC-13: the bootstrap copy keeps the self-imports, the exact versions and the install script', () => {
    const repoRoot = builtRepo();
    const home = tempDir('paqad-assemble-copy-');
    const plugin = join(home, 'plugin');
    assemblePlugin({ repoRoot, outDir: plugin });
    const env = { CLAUDE_PLUGIN_DATA: join(home, 'data') } as NodeJS.ProcessEnv;
    const linked = bootstrap.ensureStablePluginRuntime(join(plugin, 'runtime'), env);
    expect(linked).toBe(join(home, 'data', 'runtime', 'runtime'));
    expect(runSelfImports(join(home, 'data', 'runtime'))).toContain('paqad-ai/rule-scripts');
    expect(existsSync(join(linked, 'scripts/install-engine.mjs'))).toBe(true);
    const started: string[][] = [];
    const outcome = maybeStartOptionalEngineInstall(
      { ...env, PAQAD_FRAMEWORK_HOME: linked },
      {
        resolve: () => null,
        now: () => 0,
        installScript: join(linked, 'scripts/install-engine.mjs'),
        startInstall: (specs) => started.push(specs),
      },
    );
    expect(outcome).toBe('started');
    expect(started).toEqual([['@huggingface/transformers@4.3.1', 'openai@7.43.0']]);
  });

  it('check-plugin-tree started through a linked folder still checks the tree', () => {
    const link = join(tempDir('paqad-check-tree-link-'), 'scripts');
    symlinkSync(resolve('scripts'), link, 'junction');
    const run = spawnSync(
      process.execPath,
      [join(link, 'check-plugin-tree.mjs'), join(link, 'no-such-tree')],
      { encoding: 'utf8' },
    );
    expect(run.status).not.toBe(0);
    expect(run.stderr).toContain('no-such-tree');
  });

  it('AC-29: leaves every type file under dist out, at any depth, and keeps the mod types', () => {
    const repoRoot = builtRepo();
    write(repoRoot, 'dist/x.js');
    write(repoRoot, 'dist/x.d.ts');
    write(repoRoot, 'dist/nested/y.d.ts');
    const outDir = join(tempDir('paqad-assemble-types-'), 'plugin');
    assemblePlugin({ repoRoot, outDir });
    expect(existsSync(join(outDir, 'dist/x.js'))).toBe(true);
    expect(existsSync(join(outDir, 'dist/x.d.ts'))).toBe(false);
    expect(existsSync(join(outDir, 'dist/nested/y.d.ts'))).toBe(false);
    expect(existsSync(join(outDir, 'runtime/claude-plugin/mod/types/index.d.ts'))).toBe(true);
    expect(checkPluginTree(outDir)).toEqual([]);
    write(outDir, 'dist/nested/y.d.ts');
    expect(checkPluginTree(outDir)).toEqual(['dist/nested/y.d.ts is a type file under dist.']);
  });

  it('AC-9: the tree check names a failed self-import and a key outside the list', () => {
    const outDir = join(tempDir('paqad-assemble-bad-'), 'plugin');
    assemblePlugin({ repoRoot: builtRepo(), outDir });
    expect(checkPluginTree(outDir)).toEqual([]);
    const pkg = JSON.parse(readFileSync(join(outDir, 'package.json'), 'utf8')) as Record<
      string,
      unknown
    >;
    write(outDir, 'package.json', JSON.stringify({ name: pkg.name, type: pkg.type, scripts: {} }));
    const problems = checkPluginTree(outDir);
    expect(problems[0]).toContain('package.json has the keys name, type, scripts');
    expect(problems[1]).toContain('The self-imports failed.');
  });
});

describe('scripts/assemble-plugin.mjs — what the directory reads', () => {
  function importsOf(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) return importsOf(full);
      if (!/\.(m?js|tsx?)$/.test(entry.name)) return [];
      return readFileSync(full, 'utf8').includes('dist/plugin') ? [full] : [];
    });
  }

  it('AC-16: leaves dist/plugin out of the plugin tree and keeps the rest of dist', () => {
    const repoRoot = builtRepo();
    write(repoRoot, 'dist/plugin/manifest-build.js', 'export const x = 1;\n');
    write(repoRoot, 'dist/plugin/manifest-build.d.ts', 'export declare const x: number;\n');
    write(repoRoot, 'dist/plugins-other/keep.js', 'export const y = 1;\n');
    const outDir = join(tempDir('paqad-assemble-out-'), 'plugin');
    assemblePlugin({ repoRoot, outDir });
    expect(existsSync(join(outDir, 'dist/plugin'))).toBe(false);
    expect(existsSync(join(outDir, 'dist/cli/index.js'))).toBe(true);
    expect(existsSync(join(outDir, 'dist/plugins-other/keep.js'))).toBe(true);
    expect(importsOf(resolve('runtime'))).toEqual([]);
  });

  const RAW = Buffer.concat([
    Buffer.from('export const S = "'),
    Buffer.from([0x01, 0x02, 0x18, 0x1f, 0x0b, 0x0c]),
    Buffer.from('";\n'),
  ]);

  it('AC-17: rewrites raw control bytes in assembled .js as \\xNN text that still parses', async () => {
    const repoRoot = builtRepo();
    write(repoRoot, 'dist/chunk-raw.js', '');
    writeFileSync(join(repoRoot, 'dist/chunk-raw.js'), RAW);
    const clean = Buffer.from('export const T = "\\t tab and\\nnewline";\n\t// tab\r\n');
    writeFileSync(join(repoRoot, 'dist/chunk-clean.js'), clean);
    const outDir = join(tempDir('paqad-assemble-bytes-'), 'plugin');
    assemblePlugin({ repoRoot, outDir });
    const text = readFileSync(join(outDir, 'dist/chunk-raw.js'));
    expect(text.toString('latin1')).toBe('export const S = "\\x01\\x02\\x18\\x1f\\x0b\\x0c";\n');
    expect(readFileSync(join(outDir, 'dist/chunk-clean.js')).equals(clean)).toBe(true);
    expect(readFileSync(join(outDir, 'dist/cli/index.js'), 'utf8')).toBe('x');
    execFileSync(process.execPath, ['--check', join(outDir, 'dist/chunk-raw.js')]);
    const loaded = (await import(pathToFileURL(join(outDir, 'dist/chunk-raw.js')).href)) as {
      S: string;
    };
    expect([...loaded.S].map((char) => char.charCodeAt(0))).toEqual([
      0x01, 0x02, 0x18, 0x1f, 0x0b, 0x0c,
    ]);
    expect(escapeControlBytes(clean)).toBeNull();
  });

  it('AC-30: escapes 0x7F and leaves its neighbours 0x7E and 0x80 alone', () => {
    expect(escapeControlBytes(Buffer.from([0x61, 0x7f, 0x62]))!.toString('latin1')).toBe('a\\x7fb');
    expect(escapeControlBytes(Buffer.from([0x7e, 0x80]))).toBeNull();
    const mixed = escapeControlBytes(Buffer.from([0x7e, 0x7f, 0x80]))!;
    expect([...mixed]).toEqual([0x7e, ...Buffer.from('\\x7f'), 0x80]);
    const multibyte = Buffer.from('é€😀');
    expect(escapeControlBytes(multibyte)).toBeNull();
  });

  it('AC-30: a regular expression holding the byte matches the same input before and after', async () => {
    const source = Buffer.concat([
      Buffer.from('export const R = /[\\x00-'),
      Buffer.from([0x7f]),
      Buffer.from(']+/;\n'),
    ]);
    const before = tempDir('paqad-assemble-del-');
    write(before, 'raw.mjs');
    writeFileSync(join(before, 'raw.mjs'), source);
    write(before, 'escaped.mjs');
    writeFileSync(join(before, 'escaped.mjs'), escapeControlBytes(source)!);
    execFileSync(process.execPath, ['--check', join(before, 'escaped.mjs')]);
    const load = async (name: string) =>
      ((await import(pathToFileURL(join(before, name)).href)) as { R: RegExp }).R;
    const raw = await load('raw.mjs');
    const escaped = await load('escaped.mjs');
    for (const input of ['abc', '\x7f', '\x7e\x7f\x80', 'é', '\x80', '']) {
      expect(escaped.exec(input)?.[0]).toBe(raw.exec(input)?.[0]);
    }
    expect(escaped.test('\x7f')).toBe(true);
    expect(escaped.test('\x80')).toBe(false);
  });

  it('AC-2: the tree check passes a clean tree and names a file holding a raw byte', () => {
    const outDir = join(tempDir('paqad-assemble-check-'), 'plugin');
    assemblePlugin({ repoRoot: builtRepo(), outDir });
    expect(checkPluginTree(outDir)).toEqual([]);
    writeFileSync(join(outDir, 'dist/index.js'), Buffer.from([0x7f]));
    expect(checkPluginTree(outDir)).toContain('dist/index.js holds a raw control byte.');
  });

  it.runIf(builtHere())(
    'AC-2: the real tree holds no type file under dist, only the kept keys and no raw byte',
    () => {
      const outDir = join(tempDir('paqad-assemble-real-check-'), 'plugin');
      assemblePlugin({ repoRoot: resolve('.'), outDir });
      expect(checkPluginTree(outDir)).toEqual([]);
    },
    60_000,
  );

  it('AC-17: fails assembly when an escaped file no longer parses', () => {
    const repoRoot = builtRepo();
    writeFileSync(
      join(repoRoot, 'dist/broken.js'),
      Buffer.concat([Buffer.from('const a = 1;'), Buffer.from([0x01]), Buffer.from('\n')]),
    );
    expect(() =>
      assemblePlugin({ repoRoot, outDir: join(tempDir('paqad-assemble-broken-'), 'plugin') }),
    ).toThrow(/dist\/broken\.js does not parse after its control bytes were escaped/);
  });

  const built = existsSync(resolve('dist/cli/index.js'));

  it.skipIf(!built)(
    'AC-17: yaml loaded from the assembled dist still parses a document that starts with ---',
    async () => {
      const repoRoot = builtRepo();
      cpSync(resolve('dist'), join(repoRoot, 'dist'), { recursive: true });
      const outDir = join(tempDir('paqad-assemble-yaml-'), 'plugin');
      assemblePlugin({ repoRoot, outDir });
      symlinkSync(resolve('node_modules'), join(outDir, 'node_modules'), 'dir');
      const chunk = readdirSync(join(outDir, 'dist'))
        .filter((name) => name.endsWith('.js'))
        .map((name) => join(outDir, 'dist', name))
        .find((path) => readFileSync(path, 'latin1').includes('var DOCUMENT = "\\x02"'));
      expect(chunk, 'the assembled chunk that bundles yaml').toBeDefined();
      expect(readFileSync(chunk!).some((byte) => byte === 0x02)).toBe(false);
      const loaded = (await import(pathToFileURL(chunk!).href)) as {
        require_dist: () => { parse: (text: string) => unknown };
      };
      expect(loaded.require_dist().parse('---\nname: paqad\nlist:\n  - a\n')).toEqual({
        name: 'paqad',
        list: ['a'],
      });
    },
  );
});

function treeHashes(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (current: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true }).sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    )) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else
        out[
          full
            .slice(dir.length + 1)
            .split('\\')
            .join('/')
        ] = createHash('sha256').update(readFileSync(full)).digest('hex').slice(0, 16);
    }
  };
  walk(dir);
  return out;
}

describe('the Claude plugin tree stays byte-identical', () => {
  it('AC-1 INV-1: assembling with no --host gives the stored path and hash manifest', () => {
    const repoRoot = builtRepo();
    const outDir = join(tempDir('paqad-assemble-claude-identity-'), 'plugin');
    assemblePlugin({ repoRoot, outDir });
    expect(treeHashes(outDir)).toMatchInlineSnapshot(`
      {
        ".claude-plugin/marketplace.json": "401376e49b86254d",
        ".claude-plugin/plugin.json": "2df6c70e8110fe9a",
        "LICENSE": "2d711642b726b044",
        "README.md": "2d711642b726b044",
        "SECURITY.md": "2d711642b726b044",
        "assets/icon.png": "2d711642b726b044",
        "dist/cli/index.js": "2d711642b726b044",
        "dist/index.js": "d2ed4358b2b26d8a",
        "dist/rule-scripts/index.js": "321b09b8f521072b",
        "package.json": "afb1c06ee1c96bd5",
        "runtime/base/skills/fixture/scripts/run.mjs": "e3b0c44298fc1c14",
        "runtime/claude-plugin/hooks.json": "44136fa355b3678a",
        "runtime/claude-plugin/mod/register.tsx": "2d711642b726b044",
        "runtime/claude-plugin/mod/types/index.d.ts": "2d711642b726b044",
        "runtime/hooks/agent-entry-gate.mjs": "2d711642b726b044",
        "runtime/scripts/install-engine.mjs": "e3b0c44298fc1c14",
      }
    `);
  });
});

const FIXTURE_MANIFEST_BUILD = `
export function serializeOpenAIPluginHooksJson() {
  return JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'node "\${PLUGIN_ROOT}/runtime/hooks/agent-entry-gate.mjs" codex-cli', commandWindows: 'node "%PLUGIN_ROOT%/runtime/hooks/agent-entry-gate.mjs" codex-cli' }] }] } }, null, 2) + '\\n';
}
export function serializeOpenAIPluginManifest(version) {
  return JSON.stringify({ $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json', name: 'paqad', version }, null, 2) + '\\n';
}
`;

function openaiRepo(version = '1.99.4'): string {
  const root = builtRepo(version);
  write(root, 'dist/plugin/manifest-build.js', FIXTURE_MANIFEST_BUILD);
  write(root, 'runtime/claude-plugin/skills/onboard/SKILL.md', '---\nname: onboard\n---\n');
  write(root, 'runtime/claude-plugin/skills/onboard/.DS_Store');
  return root;
}

describe('the OpenAI plugin tree', () => {
  it('AC-2: assembles exactly the OpenAI tree, with no HUD mod and no .claude-plugin', async () => {
    const repoRoot = openaiRepo();
    const outDir = join(tempDir('paqad-assemble-openai-'), 'plugin');
    expect(await assembleOpenAIPlugin({ repoRoot, outDir })).toEqual({ version: '1.99.4', outDir });
    expect(readdirSync(outDir).sort()).toEqual(
      [
        '.agents',
        'LICENSE',
        'README.md',
        'SECURITY.md',
        'assets',
        'dist',
        'hooks',
        'package.json',
        'plugin.json',
        'runtime',
        'skills',
      ].sort(),
    );
    expect(existsSync(join(outDir, '.claude-plugin'))).toBe(false);
    expect(existsSync(join(outDir, 'runtime/claude-plugin/mod'))).toBe(false);
    expect(existsSync(join(outDir, 'runtime/hooks/agent-entry-gate.mjs'))).toBe(true);
    expect(existsSync(join(outDir, 'dist/plugin'))).toBe(false);
    expect(readFileSync(join(outDir, 'skills/onboard/SKILL.md'), 'utf8')).toContain('onboard');
    expect(existsSync(join(outDir, 'skills/onboard/.DS_Store'))).toBe(false);
    expect(
      JSON.parse(readFileSync(join(outDir, '.agents/plugins/marketplace.json'), 'utf8')),
    ).toEqual({
      name: 'eliyce',
      plugins: [
        {
          name: 'paqad',
          source: './',
          policy: { installation: 'AVAILABLE', authentication: 'ON_USE' },
          category: 'governance',
        },
      ],
    });
    expect(OPENAI_PLUGIN_MARKETPLACE.plugins[0]!.policy.authentication).toBe('ON_USE');
    expect(OPENAI_PLUGIN_REPO).toBe('Eliyce/paqad-openai-plugin');
  });

  it('AC-3 INV-3: writes plugin.json at the package.json version and keeps .git', async () => {
    const repoRoot = openaiRepo('2.3.4');
    const outDir = join(tempDir('paqad-assemble-openai-'), 'plugin');
    write(outDir, '.git/HEAD', 'ref');
    write(outDir, 'stale.txt');
    await assembleOpenAIPlugin({ repoRoot, outDir });
    const manifest = JSON.parse(readFileSync(join(outDir, 'plugin.json'), 'utf8'));
    const pkg = JSON.parse(readFileSync(join(outDir, 'package.json'), 'utf8'));
    expect(manifest.version).toBe('2.3.4');
    expect(pkg.version).toBe(manifest.version);
    expect(existsSync(join(outDir, '.git/HEAD'))).toBe(true);
    expect(existsSync(join(outDir, 'stale.txt'))).toBe(false);
  });

  it('AC-2: refuses a repository that was not built or an output folder holding it', async () => {
    const repoRoot = openaiRepo();
    rmSync(join(repoRoot, 'dist/plugin'), { recursive: true });
    await expect(
      assembleOpenAIPlugin({ repoRoot, outDir: tempDir('paqad-assemble-openai-') }),
    ).rejects.toThrow('dist/plugin/manifest-build.js is missing. Run pnpm build first.');
    const noSkills = openaiRepo();
    rmSync(join(noSkills, 'runtime/claude-plugin/skills'), { recursive: true });
    await expect(
      assembleOpenAIPlugin({ repoRoot: noSkills, outDir: tempDir('paqad-assemble-openai-') }),
    ).rejects.toThrow('runtime/claude-plugin/skills is missing. Run pnpm build first.');
    await expect(assembleOpenAIPlugin({ repoRoot, outDir: repoRoot })).rejects.toThrow(
      'The output folder must not hold the repository.',
    );
    const unversioned = openaiRepo();
    write(unversioned, 'package.json', '{}');
    await expect(
      assembleOpenAIPlugin({ repoRoot: unversioned, outDir: tempDir('paqad-assemble-openai-') }),
    ).rejects.toThrow('package.json has no version. Run pnpm build first.');
  });

  it('AC-2: reads --host, defaulting to claude', () => {
    expect(parseAssembleArgs(['out'])).toEqual({ target: 'out', host: 'claude' });
    expect(parseAssembleArgs(['out', '--host', 'openai'])).toEqual({
      target: 'out',
      host: 'openai',
    });
    expect(parseAssembleArgs(['--host', 'openai', 'out'])).toEqual({
      target: 'out',
      host: 'openai',
    });
    expect(() => parseAssembleArgs(['out', '--host', 'gemini'])).toThrow(
      '--host must be one of claude, openai.',
    );
  });
});

const builtForOpenAI =
  existsSync(resolve('dist/plugin/manifest-build.js')) && existsSync(resolve('dist/cli/index.js'));

describe('the generated Codex plugin hooks file', () => {
  it.skipIf(!builtForOpenAI)(
    'AC-5: every script a hook command or commandWindows names exists in the assembled tree',
    async () => {
      const outDir = join(tempDir('paqad-assemble-openai-real-'), 'plugin');
      await assembleOpenAIPlugin({ repoRoot: resolve('.'), outDir });
      const hooksFile = JSON.parse(readFileSync(join(outDir, 'hooks/hooks.json'), 'utf8')) as {
        hooks: Record<
          string,
          Array<{ hooks: Array<{ command: string; commandWindows?: string }> }>
        >;
      };
      const scripts = new Set<string>();
      for (const groups of Object.values(hooksFile.hooks)) {
        for (const group of groups) {
          for (const hook of group.hooks) {
            expect(hook.commandWindows).toBeDefined();
            for (const command of [hook.command, hook.commandWindows!]) {
              const match = /^node "(?:\$\{PLUGIN_ROOT\}|%PLUGIN_ROOT%)\/([^"]+)"/.exec(command);
              expect(match, command).not.toBeNull();
              scripts.add(match![1]!);
            }
          }
        }
      }
      expect(scripts.size).toBeGreaterThan(10);
      for (const script of scripts) expect(existsSync(join(outDir, script)), script).toBe(true);
      const manifest = JSON.parse(readFileSync(join(outDir, 'plugin.json'), 'utf8'));
      expect(manifest.extensions['com.openai'].hooks).toBe('./hooks/hooks.json');
    },
  );
});

describe('the trust step outside the hooks', () => {
  it('AC-3 AC-5 FR-33 FR-32 FR-30: the OpenAI README opens with the trust step and the Claude README is unchanged', async () => {
    const repoRoot = openaiRepo();
    writeFileSync(join(repoRoot, 'README.md'), '# paqad\n');
    const outDir = join(tempDir('paqad-assemble-openai-readme-'), 'plugin');
    await assembleOpenAIPlugin({ repoRoot, outDir });
    const readme = readFileSync(join(outDir, 'README.md'), 'utf8');
    expect(readme.startsWith(OPENAI_PLUGIN_README_NOTE)).toBe(true);
    expect(readme.endsWith(`# paqad\n${OPENAI_PLUGIN_README_TEAM}`)).toBe(true);
    expect(readme).toContain('## Trust paqad once for a whole team (Codex)');
    expect(readme).toContain('allow_managed_hooks_only = true');
    expect(readme).toContain('https://learn.chatgpt.com/docs/hooks');
    expect(readme).toContain('`/hooks`');
    expect(readme).toContain('Settings > Hooks');
    expect(readme).toContain('managed_dir');
    expect(readme).toContain('windows_managed_dir');
    expect(readme).toContain('Codex does not distribute the scripts');
    expect(readme).toContain("That also stops the plugin's own hooks");
    for (const part of [OPENAI_PLUGIN_README_NOTE, OPENAI_PLUGIN_README_TEAM]) {
      const words = part.replace(/\n(> )?/g, ' ');
      expect(words).toContain('after every paqad release');
      expect(words).toContain('installed but not enforcing anything');
      expect(words).not.toContain('that changes a hook');
      expect(words).not.toContain('only when a release changes a hook');
    }
    expect(readme).toContain('installed but not enforcing');
    expect(readme).toContain('0.147.0');
    const claudeOut = join(tempDir('paqad-assemble-claude-readme-'), 'plugin');
    assemblePlugin({ repoRoot, outDir: claudeOut });
    expect(readFileSync(join(claudeOut, 'README.md'), 'utf8')).toBe('# paqad\n');
  });

  it('FR-30 INV-7: the router tells the agent to stop and ask for hook trust when the active line is missing', () => {
    const skill = readFileSync(resolve('runtime/AGENT-ROUTER.md'), 'utf8');
    expect(skill).toContain('`paqad <version> hooks are active in this Codex session.`');
    expect(skill).toContain('stop feature work');
    expect(skill).toContain('never say a stage was enforced');
    expect(skill).toContain('`/hooks` (Codex CLI) or Settings > Hooks (Codex app)');
  });
});

describe('check-plugin-tree --host openai', () => {
  async function goodTree(): Promise<string> {
    const outDir = join(tempDir('paqad-check-openai-'), 'plugin');
    await assembleOpenAIPlugin({ repoRoot: openaiRepo(), outDir });
    return outDir;
  }
  const noShared = () => [] as string[];

  it('AC-4: passes a good tree, shared checks included', async () => {
    expect(checkOpenAIPluginTree(await goodTree())).toEqual([]);
  });

  it('AC-3 INV-3: fails when plugin.json version differs from package.json', async () => {
    const tree = await goodTree();
    const manifest = JSON.parse(readFileSync(join(tree, 'plugin.json'), 'utf8'));
    writeFileSync(join(tree, 'plugin.json'), JSON.stringify({ ...manifest, version: '0.0.1' }));
    expect(checkOpenAIPluginTree(tree, noShared)).toEqual([
      'plugin.json version is 0.0.1 but package.json is at 1.99.4.',
    ]);
  });

  it('AC-4 FR-43: fails naming each fault, one at a time', async () => {
    const cases: Array<[string, (tree: string) => void, string]> = [
      [
        'wrong $schema',
        (tree) => {
          const manifest = JSON.parse(readFileSync(join(tree, 'plugin.json'), 'utf8'));
          writeFileSync(join(tree, 'plugin.json'), JSON.stringify({ ...manifest, $schema: 'x' }));
        },
        'plugin.json $schema is x, not https://agent-plugins.org/schemas/1.0.0/plugin.schema.json.',
      ],
      [
        'symlinked plugin.json',
        (tree) => {
          const real = join(tree, 'real-plugin.json');
          cpSync(join(tree, 'plugin.json'), real);
          rmSync(join(tree, 'plugin.json'));
          symlinkSync(real, join(tree, 'plugin.json'));
        },
        'plugin.json is a symlink; Codex rejects a symlinked root plugin.json.',
      ],
      [
        'no root skills',
        (tree) => rmSync(join(tree, 'skills'), { recursive: true }),
        'skills/ is missing at the plugin root.',
      ],
      [
        'unparsable marketplace',
        (tree) => writeFileSync(join(tree, '.agents/plugins/marketplace.json'), '{'),
        '.agents/plugins/marketplace.json does not parse',
      ],
      [
        'a command naming a missing script',
        (tree) => rmSync(join(tree, 'runtime/hooks/agent-entry-gate.mjs')),
        'hooks/hooks.json has a command naming runtime/hooks/agent-entry-gate.mjs, which is missing.',
      ],
      [
        'a commandWindows naming a missing script',
        (tree) => {
          const file = JSON.parse(readFileSync(join(tree, 'hooks/hooks.json'), 'utf8'));
          file.hooks.SessionStart[0].hooks[0].commandWindows =
            'node "%PLUGIN_ROOT%/runtime/hooks/gone.mjs" codex-cli';
          writeFileSync(join(tree, 'hooks/hooks.json'), JSON.stringify(file));
        },
        'hooks/hooks.json has a commandWindows naming runtime/hooks/gone.mjs, which is missing.',
      ],
    ];
    for (const [label, breakTree, message] of cases) {
      const tree = await goodTree();
      breakTree(tree);
      const problems = checkOpenAIPluginTree(tree, noShared);
      expect(problems.length, label).toBeGreaterThan(0);
      expect(problems[0], label).toContain(message);
      expect(checkOpenAIPluginTree(await goodTree(), noShared), label).toEqual([]);
    }
  });

  it('AC-4: the command line takes --host openai', async () => {
    const tree = await goodTree();
    rmSync(join(tree, 'skills'), { recursive: true });
    const result = spawnSync(
      process.execPath,
      [resolve('scripts/check-plugin-tree.mjs'), tree, '--host', 'openai'],
      { encoding: 'utf8' },
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('skills/ is missing at the plugin root.');
  });
});
