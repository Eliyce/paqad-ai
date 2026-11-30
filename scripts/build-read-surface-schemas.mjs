#!/usr/bin/env node

import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { checkReport, syncSchemaFiles } from './lib/read-surface-schemas.mjs';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const builtModule = join(repoRoot, 'dist', 'feature-evidence', 'read-surface.js');

if (!existsSync(builtModule)) {
  console.error(
    '[paqad] dist/feature-evidence/read-surface.js is missing; run `pnpm run build` first',
  );
  process.exit(1);
}

const { READ_SURFACE_SCHEMA_DIR, readSurfaceSchemas, renderReadSurfaceSchema } = await import(
  pathToFileURL(builtModule).href
);

const check = process.argv.includes('--check');
const files = readSurfaceSchemas().map((entry) => ({
  file: entry.file,
  content: renderReadSurfaceSchema(entry),
}));
const result = syncSchemaFiles({ dir: join(repoRoot, READ_SURFACE_SCHEMA_DIR), files, check });

if (check) {
  const report = checkReport(result.stale, READ_SURFACE_SCHEMA_DIR);
  (report.ok ? console.log : console.error)(report.message);
  process.exit(report.ok ? 0 : 1);
}

const changed = [...result.written, ...result.removed];
console.log(
  changed.length === 0
    ? `[paqad] read-surface schemas already current (${READ_SURFACE_SCHEMA_DIR})`
    : `[paqad] read-surface schemas written:\n  ${changed.map((name) => `${READ_SURFACE_SCHEMA_DIR}/${name}`).join('\n  ')}`,
);
