import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const SCHEMA_SUFFIX = '.schema.json';

export function listSchemaFiles(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(SCHEMA_SUFFIX))
    .map((entry) => entry.name)
    .sort();
}

export function staleSchemaFiles(dir, files) {
  const wanted = new Map(files.map((file) => [file.file, file.content]));
  const stale = new Set();
  for (const [name, content] of wanted) {
    const path = join(dir, name);
    if (!existsSync(path) || readFileSync(path, 'utf8') !== content) stale.add(name);
  }
  for (const name of listSchemaFiles(dir)) {
    if (!wanted.has(name)) stale.add(name);
  }
  return [...stale].sort();
}

export function syncSchemaFiles({ dir, files, check }) {
  const stale = staleSchemaFiles(dir, files);
  if (check) return { stale, written: [], removed: [] };
  mkdirSync(dir, { recursive: true });
  const wanted = new Map(files.map((file) => [file.file, file.content]));
  const written = [];
  const removed = [];
  for (const name of stale) {
    const content = wanted.get(name);
    if (content === undefined) {
      rmSync(join(dir, name), { force: true });
      removed.push(name);
    } else {
      writeFileSync(join(dir, name), content, 'utf8');
      written.push(name);
    }
  }
  return { stale, written, removed };
}

export function checkReport(stale, relDir) {
  if (stale.length === 0)
    return { ok: true, message: `[paqad] read-surface schemas are current (${relDir})` };
  return {
    ok: false,
    message: [
      '[paqad] read-surface schemas are stale; run `pnpm run schemas:build` and commit the result:',
      ...stale.map((name) => `  ${relDir}/${name}`),
    ].join('\n'),
  };
}
