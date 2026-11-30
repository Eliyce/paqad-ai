import { join } from 'node:path';

import { execa } from 'execa';
import fg from 'fast-glob';
import { describe, expect, it } from 'vitest';

import { READ_SURFACE_SCHEMA_DIR } from '@/feature-evidence/read-surface.js';

const REPO = join(__dirname, '..', '..', '..');

interface PackEntry {
  files: Array<{ path: string }>;
}

function packEntry(stdout: string): PackEntry {
  const parsed = JSON.parse(stdout) as PackEntry[] | Record<string, PackEntry>;
  const entry = Array.isArray(parsed) ? parsed[0] : Object.values(parsed)[0];
  if (!entry) throw new Error('npm pack --dry-run --json printed no package');
  return entry;
}

describe('the npm tarball (RS-2, RS-4, RS-7)', () => {
  it('AC-1: lists every schema, sample and reader-rules file, without publishing', async () => {
    const shipped = fg
      .sync('**/*', { cwd: join(REPO, READ_SURFACE_SCHEMA_DIR), onlyFiles: true })
      .sort()
      .map((file) => `${READ_SURFACE_SCHEMA_DIR}/${file}`);
    expect(shipped).toContain(`${READ_SURFACE_SCHEMA_DIR}/READER-RULES.md`);
    expect(shipped.filter((file) => file.endsWith('.schema.json')).length).toBeGreaterThan(0);
    expect(shipped.filter((file) => file.includes('/samples/')).length).toBeGreaterThan(0);

    const { stdout } = await execa(
      'npm',
      ['pack', '--dry-run', '--json', '--ignore-scripts', '--offline'],
      { cwd: REPO, env: { npm_config_offline: 'true', npm_config_audit: 'false' } },
    );
    const packed = new Set(packEntry(stdout).files.map((file) => file.path));
    expect(shipped.filter((file) => !packed.has(file))).toEqual([]);
  }, 120_000);

  it('AC-1: reads both shapes npm prints and refuses an empty result', () => {
    const entry = { files: [{ path: 'a' }] };
    expect(packEntry(JSON.stringify([entry]))).toEqual(entry);
    expect(packEntry(JSON.stringify({ 'paqad-ai': entry }))).toEqual(entry);
    expect(() => packEntry('[]')).toThrow('printed no package');
  });
});
