import { spawnSync } from 'node:child_process';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { READ_SURFACE_SCHEMA_DIR } from '@/feature-evidence/read-surface.js';

const REPO = join(__dirname, '..', '..', '..');
const PACKAGE = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8')) as {
  name: string;
  exports: Record<string, unknown>;
};
const SCHEMAS = readdirSync(join(REPO, READ_SURFACE_SCHEMA_DIR))
  .filter((file) => file.endsWith('.schema.json'))
  .sort();
const dirs: string[] = [];

afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function installedCopy(): string {
  const project = mkdtempSync(join(tmpdir(), 'paqad-schema-export-'));
  dirs.push(project);
  const root = join(project, 'node_modules', PACKAGE.name);
  mkdirSync(root, { recursive: true });
  cpSync(join(REPO, 'package.json'), join(root, 'package.json'));
  cpSync(join(REPO, READ_SURFACE_SCHEMA_DIR), join(root, READ_SURFACE_SCHEMA_DIR), {
    recursive: true,
  });
  for (const file of ['dist/index.js', 'dist/cli/index.js', 'dist/rule-scripts/index.js']) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), 'export {};\n');
  }
  writeFileSync(join(project, 'package.json'), '{"type":"module"}\n');
  return project;
}

function resolveIn(project: string, specifiers: string[]): Record<string, string> {
  const script = [
    "import { createRequire } from 'node:module';",
    "const require = createRequire(new URL('./package.json', import.meta.url));",
    `const out = {};`,
    `for (const spec of ${JSON.stringify(specifiers)}) {`,
    "  out[spec] = spec.endsWith('.json') ? require(spec).$id : import.meta.resolve(spec);",
    '}',
    'console.log(JSON.stringify(out));',
  ].join('\n');
  writeFileSync(join(project, 'resolve.mjs'), script);
  const result = spawnSync(process.execPath, ['resolve.mjs'], { cwd: project, encoding: 'utf8' });
  expect(result.status, result.stderr).toBe(0);
  return JSON.parse(result.stdout) as Record<string, string>;
}

describe('the schema export (RS-8)', () => {
  it('AC-51: adds only ./schemas/* beside the unchanged ., ./cli and ./rule-scripts exports', () => {
    expect(PACKAGE.exports).toEqual({
      '.': { import: './dist/index.js', types: './dist/index.d.ts' },
      './cli': { import: './dist/cli/index.js', types: './dist/cli/index.d.ts' },
      './rule-scripts': {
        import: './dist/rule-scripts/index.js',
        types: './dist/rule-scripts/index.d.ts',
      },
      './schemas/*': `./${READ_SURFACE_SCHEMA_DIR}/*`,
    });
  });

  it('AC-51: an installed package resolves and loads every shipped schema, and the existing exports still resolve', () => {
    expect(SCHEMAS).toContain('hud-snapshot.schema.json');
    const project = installedCopy();
    const specs = SCHEMAS.map((file) => `${PACKAGE.name}/schemas/${file}`);
    const code = ['', '/cli', '/rule-scripts'].map((sub) => `${PACKAGE.name}${sub}`);
    const resolved = resolveIn(project, [...specs, ...code]);
    for (const file of SCHEMAS) {
      expect(resolved[`${PACKAGE.name}/schemas/${file}`]).toBe(
        `paqad://schemas/${file.replace('.schema.json', '.json')}`,
      );
    }
    expect(resolved[PACKAGE.name]).toMatch(/node_modules\/paqad-ai\/dist\/index\.js$/);
    expect(resolved[`${PACKAGE.name}/cli`]).toMatch(
      /node_modules\/paqad-ai\/dist\/cli\/index\.js$/,
    );
    expect(resolved[`${PACKAGE.name}/rule-scripts`]).toMatch(
      /node_modules\/paqad-ai\/dist\/rule-scripts\/index\.js$/,
    );
  });
});
