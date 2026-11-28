#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { escapeControlBytes, PLUGIN_PACKAGE_KEYS } from './assemble-plugin.mjs';

export const SELF_IMPORTS = ['paqad-ai', 'paqad-ai/rule-scripts'];

const INSTALL_SCRIPT = 'runtime/scripts/install-engine.mjs';

function filesUnder(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.name === '.git') return [];
    return entry.isDirectory() ? filesUnder(path) : [path];
  });
}

function hasTypesCondition(value) {
  if (typeof value !== 'object' || value === null) return false;
  return Object.entries(value).some(
    ([condition, target]) => condition === 'types' || hasTypesCondition(target),
  );
}

export function selfImportScriptsDir(tree) {
  const skills = join(tree, 'runtime', 'base', 'skills');
  const found = readdirSync(skills)
    .map((skill) => join(skills, skill, 'scripts'))
    .find((dir) => existsSync(dir));
  if (found === undefined)
    throw new Error('no skill under runtime/base/skills has a scripts folder.');
  return found;
}

export function runSelfImports(tree) {
  const scripts = selfImportScriptsDir(tree);
  const probe = join(scripts, '.plugin-tree-probe.mjs');
  writeFileSync(
    probe,
    SELF_IMPORTS.map(
      (name) =>
        `console.log(${JSON.stringify(name)}, Object.keys(await import(${JSON.stringify(name)})).length);`,
    ).join('\n'),
  );
  try {
    return execFileSync(process.execPath, [probe], {
      encoding: 'utf8',
      stdio: 'pipe',
      cwd: scripts,
    });
  } finally {
    rmSync(probe, { force: true });
  }
}

export function checkPluginTree(tree) {
  const root = resolve(tree);
  const problems = [];
  const paths = filesUnder(root).map((path) => relative(root, path).split(sep).join('/'));
  for (const path of paths) {
    if (path.startsWith('dist/') && path.endsWith('.d.ts')) {
      problems.push(`${path} is a type file under dist.`);
    }
    if (path.endsWith('.js') && escapeControlBytes(readFileSync(join(root, path))) !== null) {
      problems.push(`${path} holds a raw control byte.`);
    }
  }
  if (!paths.includes(INSTALL_SCRIPT)) problems.push(`${INSTALL_SCRIPT} is missing.`);
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const keys = Object.keys(pkg).join(', ');
  if (keys !== PLUGIN_PACKAGE_KEYS.join(', ')) {
    problems.push(`package.json has the keys ${keys}, not ${PLUGIN_PACKAGE_KEYS.join(', ')}.`);
  }
  if (hasTypesCondition(pkg.exports)) problems.push('package.json exports has a types condition.');
  try {
    runSelfImports(root);
  } catch (error) {
    const detail =
      error instanceof Error && 'stderr' in error ? String(error.stderr).trim() : String(error);
    problems.push(`The self-imports failed. ${detail}`);
  }
  return problems;
}

export const OPENAI_PLUGIN_SCHEMA = 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json';

const PLUGIN_SCRIPT = /"(?:\$\{PLUGIN_ROOT\}|%PLUGIN_ROOT%)\/([^"]+)"/;

function readJson(root, rel, problems) {
  try {
    return JSON.parse(readFileSync(join(root, rel), 'utf8'));
  } catch (error) {
    problems.push(
      `${rel} does not parse: ${error instanceof Error ? error.message : String(error)}`,
    );
    return null;
  }
}

function checkOpenAIManifest(root, problems) {
  const path = join(root, 'plugin.json');
  let stat;
  try {
    stat = lstatSync(path);
  } catch {
    problems.push('plugin.json is missing.');
    return;
  }
  if (stat.isSymbolicLink()) {
    problems.push('plugin.json is a symlink; Codex rejects a symlinked root plugin.json.');
    return;
  }
  const manifest = readJson(root, 'plugin.json', problems);
  if (manifest === null) return;
  if (manifest.$schema !== OPENAI_PLUGIN_SCHEMA) {
    problems.push(
      `plugin.json $schema is ${manifest.$schema ?? 'missing'}, not ${OPENAI_PLUGIN_SCHEMA}.`,
    );
  }
  if (manifest.name !== 'paqad')
    problems.push(`plugin.json name is ${manifest.name ?? 'missing'}, not paqad.`);
  const pkg = readJson(root, 'package.json', []);
  const version = pkg?.version;
  if (typeof manifest.version !== 'string' || manifest.version !== version) {
    problems.push(
      `plugin.json version is ${manifest.version ?? 'missing'} but package.json is at ${version ?? 'no version'}.`,
    );
  }
}

function checkOpenAIMarketplace(root, problems) {
  const rel = '.agents/plugins/marketplace.json';
  const marketplace = readJson(root, rel, problems);
  if (marketplace === null) return;
  const plugins = Array.isArray(marketplace.plugins) ? marketplace.plugins : [];
  if (!plugins.some((entry) => entry?.name === 'paqad')) {
    problems.push(`${rel} has no paqad entry.`);
  }
}

function checkOpenAIHooks(root, problems) {
  const rel = 'hooks/hooks.json';
  const file = readJson(root, rel, problems);
  if (file === null) return;
  const events = file.hooks && typeof file.hooks === 'object' ? Object.values(file.hooks) : [];
  for (const groups of events) {
    for (const group of Array.isArray(groups) ? groups : []) {
      for (const hook of Array.isArray(group?.hooks) ? group.hooks : []) {
        for (const key of ['command', 'commandWindows']) {
          const command = hook?.[key];
          if (command === undefined) continue;
          const script = PLUGIN_SCRIPT.exec(String(command))?.[1];
          if (script === undefined) {
            problems.push(`${rel} has a ${key} that names no plugin script: ${command}`);
          } else if (!existsSync(join(root, script))) {
            problems.push(`${rel} has a ${key} naming ${script}, which is missing.`);
          }
        }
      }
    }
  }
}

export function checkOpenAIPluginTree(tree, shared = checkPluginTree) {
  const root = resolve(tree);
  const problems = [...shared(root)];
  checkOpenAIManifest(root, problems);
  checkOpenAIMarketplace(root, problems);
  checkOpenAIHooks(root, problems);
  let skills;
  try {
    skills = lstatSync(join(root, 'skills'));
  } catch {
    skills = undefined;
  }
  if (!skills || !skills.isDirectory()) problems.push('skills/ is missing at the plugin root.');
  return problems;
}

function isDirectRun() {
  if (process.argv[1] === undefined) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isDirectRun()) {
  const args = process.argv.slice(2);
  const hostAt = args.indexOf('--host');
  const host = hostAt === -1 ? 'claude' : args.splice(hostAt, 2)[1];
  const target = args[0];
  if (!target || !['claude', 'openai'].includes(host)) {
    console.error('Usage: node scripts/check-plugin-tree.mjs <assembled plugin folder>');
    process.exit(1);
  }
  const problems = host === 'openai' ? checkOpenAIPluginTree(target) : checkPluginTree(target);
  for (const problem of problems) console.error(problem);
  if (problems.length > 0) process.exit(1);
  console.log(`The plugin tree in ${target} passed.`);
}
