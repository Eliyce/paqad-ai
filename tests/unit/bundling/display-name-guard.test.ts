import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

import { describe, expect, it } from 'vitest';

import { checkDisplayNameGuard, NAMED_SURFACES } from './display-name-guard.js';

const REPO = join(__dirname, '..', '..', '..');
const BASELINE_PATH = join(__dirname, 'display-name-baseline.json');

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.ts$/.test(name) && !name.endsWith('.d.ts')) out.push(full);
  }
  return out;
}

function repoFiles(): { path: string; text: string }[] {
  const paths = [
    ...walk(join(REPO, 'src')),
    ...NAMED_SURFACES.filter((p) => !p.startsWith('src/')).map((p) => join(REPO, p)),
  ];
  return [...new Set(paths)].map((full) => ({
    path: relative(REPO, full).split(sep).join('/'),
    text: readFileSync(full, 'utf8'),
  }));
}

function baseline(): Record<string, number> {
  return (JSON.parse(readFileSync(BASELINE_PATH, 'utf8')) as { files: Record<string, number> })
    .files;
}

describe('NAME-4 display name guard (AC-9)', () => {
  it('AC-9 the repository holds no new bare paqad literal and none on a named surface', () => {
    const files = repoFiles();
    if (process.env.PAQAD_RECORD_DISPLAY_NAME_BASELINE === '1') {
      const { counts } = checkDisplayNameGuard(files, {});
      const total = Object.values(counts).reduce((sum, n) => sum + n, 0);
      writeFileSync(BASELINE_PATH, `${JSON.stringify({ total, files: counts }, null, 2)}\n`);
    }
    const result = checkDisplayNameGuard(files, baseline());
    expect(result.failures).toEqual([]);
    if (Object.keys(result.lower).length > 0) {
      console.warn(
        `display name guard: counts fell, record them in ${relative(REPO, BASELINE_PATH)}: ${JSON.stringify(result.lower)}`,
      );
    }
    // A whole-repo scan: slow on a busy CI runner, so it gets more than the default 10 s.
  }, 60_000);

  it('AC-9 a new bare literal fails naming the file and line', () => {
    const result = checkDisplayNameGuard(
      [{ path: 'src/x.ts', text: "const a = 'ok';\nconst b = 'paqad says hi';\n" }],
      {},
      [],
    );
    expect(result.failures).toHaveLength(1);
    expect(result.failures[0]).toContain('src/x.ts:2');
  });

  it('AC-9 a removed literal passes and asks for the lower count', () => {
    const result = checkDisplayNameGuard(
      [{ path: 'src/x.ts', text: "const b = 'paqad says hi';\n" }],
      { 'src/x.ts': 2 },
      [],
    );
    expect(result.failures).toEqual([]);
    expect(result.lower).toEqual({ 'src/x.ts': 1 });
  });

  it('AC-9 a bare word on a named surface fails even when the total did not rise', () => {
    const result = checkDisplayNameGuard(
      [{ path: 'src/stage.ts', text: "const line = '**▸ paqad** · hello';\n" }],
      { 'src/stage.ts': 5 },
      ['src/stage.ts'],
    );
    expect(result.failures[0]).toContain('src/stage.ts:1');
  });

  it('exempts paths, the command name, variables and the audit detail', () => {
    const text =
      "const a = '.paqad/x paqad-ai PAQAD_HOME paqad@eliyce paqad-planning checks by paqad';\n";
    expect(checkDisplayNameGuard([{ path: 'src/y.ts', text }], {}, []).failures).toEqual([]);
  });
});
