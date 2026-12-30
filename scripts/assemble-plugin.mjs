#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const PLUGIN_TREE = [
  '.claude-plugin/plugin.json',
  'package.json',
  'dist',
  'runtime',
  'README.md',
  'LICENSE',
  'SECURITY.md',
  'assets/icon.png',
];

export const PLUGIN_PACKAGE_KEYS = [
  'name',
  'version',
  'description',
  'type',
  'license',
  'exports',
  'paqadEngines',
];

export const PLUGIN_ENGINES = ['@huggingface/transformers', 'openai'];

const EXACT_VERSION = /^\d+\.\d+\.\d+$/;

export const PLUGIN_REPO = 'Eliyce/paqad-claude-plugin';

export const OPENAI_PLUGIN_REPO = 'Eliyce/paqad-openai-plugin';

export const PLUGIN_HOSTS = ['claude', 'openai'];

export const OPENAI_PLUGIN_TREE = [
  'package.json',
  'dist',
  'runtime',
  'README.md',
  'LICENSE',
  'SECURITY.md',
  'assets/icon.png',
];

export const OPENAI_PLUGIN_SKILLS_SOURCE = 'runtime/claude-plugin/skills';

export const OPENAI_PLUGIN_README_NOTE = [
  '> **paqad for OpenAI Codex: trust its hooks.** After you install paqad, and again after every paqad release',
  '> (Codex checks the whole plugin folder, so it asks also when no hook changed), open `/hooks` in Codex CLI (or',
  "> Settings > Hooks in the Codex app) and trust paqad's hooks. Until you do, paqad is installed but not enforcing anything.",
  '> Each release says whether hooks changed.',
  '> paqad needs Codex 0.147.0 or later.',
  '',
  '',
].join('\n');

export const OPENAI_PLUGIN_README_TEAM = [
  '',
  '## Trust paqad once for a whole team (Codex)',
  '',
  "Codex asks each developer to trust paqad's hooks, and again after every paqad release, because it checks the whole plugin folder.",
  'Until a developer trusts them, paqad is installed but not enforcing anything.',
  "An admin can skip that step by declaring paqad's hooks as managed hooks. Codex marks managed hooks as trusted by policy, and",
  "developers can't turn them off in the hook browser.",
  '',
  '- Declare the hooks under `[hooks]` in `requirements.toml`. To keep them on for users who turned hooks off, also set `hooks = true` under `[features]` there.',
  '- Point `managed_dir` (macOS and Linux) and `windows_managed_dir` (Windows) at the folder where you install the hook scripts. Use absolute script paths under it.',
  "- Codex does not distribute the scripts in `managed_dir`. Your own tooling installs and updates them, for example from this plugin's `runtime/hooks/` folder.",
  "- To ignore user, project, session and plugin hooks and run only managed hooks, set `allow_managed_hooks_only = true`. That also stops the plugin's own hooks, so declare every paqad hook you need as managed first.",
  '',
  'Source: https://learn.chatgpt.com/docs/hooks (section "Managed hooks in local Codex"). Check the live page before you roll this out, because Codex changes often.',
  '',
].join('\n');

export const OPENAI_PLUGIN_MARKETPLACE = {
  name: 'eliyce',
  plugins: [
    {
      name: 'paqad',
      source: './',
      policy: { installation: 'AVAILABLE', authentication: 'ON_USE' },
      category: 'governance',
    },
  ],
};

export const PLUGIN_MARKETPLACE = {
  name: 'eliyce',
  owner: { name: 'Eliyce' },
  description: 'paqad for Claude Code',
  metadata: {
    description:
      "paqad for Claude Code: your team's rules, enforced at edit time, with evidence for every change.",
  },
  plugins: [
    {
      name: 'paqad',
      displayName: 'paqad',
      source: './',
      description: "Your team's rules, enforced at edit time, with evidence for every change.",
      category: 'governance',
      homepage: 'https://paqad.ai',
      keywords: ['governance', 'code-review', 'evidence', 'rules', 'quality-gates', 'compliance'],
    },
  ],
};

const KEEP_IN_OUTPUT = new Set(['.git']);

export const NEVER_SHIPPED = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini', '__MACOSX']);

function readVersion(path) {
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8'));
    return typeof parsed.version === 'string' ? parsed.version : null;
  } catch {
    return null;
  }
}

function isShippedFile(runtimeRoot, distRoot, path) {
  if (NEVER_SHIPPED.has(basename(path)) || path.endsWith('.map')) return false;
  const distPluginRoot = join(distRoot, 'plugin');
  if (path === distPluginRoot || path.startsWith(`${distPluginRoot}${sep}`)) return false;
  if (path.startsWith(`${distRoot}${sep}`) && path.endsWith('.d.ts')) return false;
  const rel = relative(runtimeRoot, path).split(sep).join('/');
  if (rel.startsWith('..') || !rel.startsWith('claude-plugin/mod')) return true;
  if (rel === 'claude-plugin/mod/test' || rel.startsWith('claude-plugin/mod/test/')) return false;
  return !/\.test\.tsx?$/.test(rel);
}

function pinnedEngines(root) {
  return Object.fromEntries(
    PLUGIN_ENGINES.map((name) => {
      const version = readVersion(join(root, 'node_modules', name, 'package.json'));
      if (version === null) throw new Error(`${name} is not installed. Run pnpm install first.`);
      if (!EXACT_VERSION.test(version)) {
        throw new Error(`${name} has version ${version}, which is not an exact x.y.z version.`);
      }
      return [name, version];
    }),
  );
}

function withoutTypes(value) {
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([condition]) => condition !== 'types')
      .map(([condition, target]) => [condition, withoutTypes(target)]),
  );
}

function exportTargets(value) {
  if (typeof value === 'string') return [value];
  return Object.values(value).flatMap(exportTargets);
}

function isInPluginTree(rel) {
  return PLUGIN_TREE.some((name) => rel === name || rel.startsWith(`${name}/`));
}

function pluginPackage(root, runtimeRoot, distRoot) {
  const repoPackage = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  if (typeof repoPackage.exports !== 'object' || repoPackage.exports === null) {
    throw new Error('package.json has no exports to carry into the plugin.');
  }
  const paqadEngines = pinnedEngines(root);
  const exports = withoutTypes(repoPackage.exports);
  for (const target of exportTargets(exports)) {
    const star = target.indexOf('*');
    const path = join(root, star === -1 ? target : target.slice(0, star).replace(/\/$/, ''));
    const shipped =
      existsSync(path) &&
      isInPluginTree(relative(root, path).split(sep).join('/')) &&
      isShippedFile(runtimeRoot, distRoot, path);
    if (!shipped) throw new Error(`${target} in exports is missing from the assembled tree.`);
  }
  const generated = { ...repoPackage, type: 'module', exports, paqadEngines };
  return Object.fromEntries(PLUGIN_PACKAGE_KEYS.map((key) => [key, generated[key]]));
}

function isControlByte(byte) {
  return (
    (byte >= 0x01 && byte <= 0x08) ||
    byte === 0x0b ||
    byte === 0x0c ||
    (byte >= 0x0e && byte <= 0x1f) ||
    byte === 0x7f
  );
}

export function escapeControlBytes(bytes) {
  if (!bytes.some(isControlByte)) return null;
  const out = [];
  for (const byte of bytes) {
    if (isControlByte(byte)) out.push(...Buffer.from(`\\x${byte.toString(16).padStart(2, '0')}`));
    else out.push(byte);
  }
  return Buffer.from(out);
}

function jsFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (KEEP_IN_OUTPUT.has(entry.name)) return [];
    if (entry.isDirectory()) return jsFiles(path);
    return entry.isFile() && entry.name.endsWith('.js') ? [path] : [];
  });
}

function escapeTreeControlBytes(out) {
  for (const path of jsFiles(out)) {
    const escaped = escapeControlBytes(readFileSync(path));
    if (escaped === null) continue;
    writeFileSync(path, escaped);
    try {
      execFileSync(process.execPath, ['--check', path], { stdio: 'pipe' });
    } catch (error) {
      const detail = error instanceof Error && 'stderr' in error ? String(error.stderr).trim() : '';
      throw new Error(
        `${relative(out, path).split(sep).join('/')} does not parse after its control bytes were escaped.${detail ? ` ${detail}` : ''}`,
        { cause: error },
      );
    }
  }
}

export function assemblePlugin({ repoRoot, outDir }) {
  const root = resolve(repoRoot);
  const out = resolve(outDir);
  if (out === root || root.startsWith(`${out}${sep}`)) {
    throw new Error('The output folder must not hold the repository.');
  }
  for (const name of PLUGIN_TREE) {
    if (!existsSync(join(root, name))) {
      throw new Error(`${name} is missing. Run pnpm build first.`);
    }
  }
  const packageVersion = readVersion(join(root, 'package.json'));
  const pluginVersion = readVersion(join(root, '.claude-plugin', 'plugin.json'));
  if (packageVersion === null || packageVersion !== pluginVersion) {
    throw new Error(
      `plugin.json is at ${pluginVersion ?? 'no version'} but package.json is at ${packageVersion ?? 'no version'}. Run pnpm build first.`,
    );
  }
  const runtimeRoot = join(root, 'runtime');
  const distRoot = join(root, 'dist');
  const generatedPackage = pluginPackage(root, runtimeRoot, distRoot);
  mkdirSync(out, { recursive: true });
  for (const name of readdirSync(out)) {
    if (!KEEP_IN_OUTPUT.has(name)) rmSync(join(out, name), { recursive: true, force: true });
  }
  for (const name of PLUGIN_TREE) {
    if (name === 'package.json') continue;
    mkdirSync(dirname(join(out, name)), { recursive: true });
    cpSync(join(root, name), join(out, name), {
      recursive: true,
      filter: (path) => isShippedFile(runtimeRoot, distRoot, path),
    });
  }
  escapeTreeControlBytes(out);
  writeFileSync(join(out, 'package.json'), `${JSON.stringify(generatedPackage, null, 2)}\n`);
  writeFileSync(
    join(out, '.claude-plugin', 'marketplace.json'),
    `${JSON.stringify(PLUGIN_MARKETPLACE, null, 2)}\n`,
  );
  return { version: packageVersion, outDir: out };
}

function isOpenAIShippedFile(runtimeRoot, distRoot, path) {
  const rel = relative(runtimeRoot, path).split(sep).join('/');
  if (rel === 'claude-plugin/mod' || rel.startsWith('claude-plugin/mod/')) return false;
  return isShippedFile(runtimeRoot, distRoot, path);
}

function clearOutput(out) {
  mkdirSync(out, { recursive: true });
  for (const name of readdirSync(out)) {
    if (!KEEP_IN_OUTPUT.has(name)) rmSync(join(out, name), { recursive: true, force: true });
  }
}

async function loadManifestBuild(root) {
  const path = join(root, 'dist', 'plugin', 'manifest-build.js');
  if (!existsSync(path))
    throw new Error('dist/plugin/manifest-build.js is missing. Run pnpm build first.');
  return import(pathToFileURL(path).href);
}

export async function assembleOpenAIPlugin({ repoRoot, outDir }) {
  const root = resolve(repoRoot);
  const out = resolve(outDir);
  if (out === root || root.startsWith(`${out}${sep}`)) {
    throw new Error('The output folder must not hold the repository.');
  }
  for (const name of [...OPENAI_PLUGIN_TREE, OPENAI_PLUGIN_SKILLS_SOURCE]) {
    if (!existsSync(join(root, name))) {
      throw new Error(`${name} is missing. Run pnpm build first.`);
    }
  }
  const packageVersion = readVersion(join(root, 'package.json'));
  if (packageVersion === null) {
    throw new Error('package.json has no version. Run pnpm build first.');
  }
  const runtimeRoot = join(root, 'runtime');
  const distRoot = join(root, 'dist');
  const generatedPackage = pluginPackage(root, runtimeRoot, distRoot);
  const manifestBuild = await loadManifestBuild(root);
  clearOutput(out);
  for (const name of OPENAI_PLUGIN_TREE) {
    if (name === 'package.json') continue;
    mkdirSync(dirname(join(out, name)), { recursive: true });
    cpSync(join(root, name), join(out, name), {
      recursive: true,
      filter: (path) => isOpenAIShippedFile(runtimeRoot, distRoot, path),
    });
  }
  cpSync(join(root, OPENAI_PLUGIN_SKILLS_SOURCE), join(out, 'skills'), {
    recursive: true,
    filter: (path) => !NEVER_SHIPPED.has(basename(path)),
  });
  escapeTreeControlBytes(out);
  writeFileSync(
    join(out, 'README.md'),
    `${OPENAI_PLUGIN_README_NOTE}${readFileSync(join(root, 'README.md'), 'utf8')}${OPENAI_PLUGIN_README_TEAM}`,
  );
  writeFileSync(join(out, 'package.json'), `${JSON.stringify(generatedPackage, null, 2)}\n`);
  writeFileSync(
    join(out, 'plugin.json'),
    manifestBuild.serializeOpenAIPluginManifest(packageVersion),
  );
  mkdirSync(join(out, 'hooks'), { recursive: true });
  writeFileSync(join(out, 'hooks', 'hooks.json'), manifestBuild.serializeOpenAIPluginHooksJson());
  mkdirSync(join(out, '.agents', 'plugins'), { recursive: true });
  writeFileSync(
    join(out, '.agents', 'plugins', 'marketplace.json'),
    `${JSON.stringify(OPENAI_PLUGIN_MARKETPLACE, null, 2)}\n`,
  );
  return { version: packageVersion, outDir: out };
}

export function parseAssembleArgs(argv) {
  const args = [...argv];
  let host = 'claude';
  const at = args.indexOf('--host');
  if (at !== -1) {
    host = args[at + 1];
    args.splice(at, 2);
  }
  if (!PLUGIN_HOSTS.includes(host)) {
    throw new Error(`--host must be one of ${PLUGIN_HOSTS.join(', ')}.`);
  }
  return { target: args[0], host };
}

function isDirectRun() {
  return (
    process.argv[1] !== undefined &&
    import.meta.url === pathToFileURL(resolve(process.argv[1])).href
  );
}

if (isDirectRun()) {
  let parsed;
  try {
    parsed = parseAssembleArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
  if (!parsed.target) {
    console.error(
      `Usage: node scripts/assemble-plugin.mjs <output folder, a clone of ${PLUGIN_REPO}>`,
    );
    process.exit(1);
  }
  try {
    const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
    if (parsed.host === 'openai') {
      const result = await assembleOpenAIPlugin({ repoRoot, outDir: parsed.target });
      console.log(`Assembled paqad OpenAI plugin v${result.version} in ${result.outDir}`);
    } else {
      const result = assemblePlugin({ repoRoot, outDir: parsed.target });
      console.log(`Assembled paqad plugin v${result.version} in ${result.outDir}`);
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
