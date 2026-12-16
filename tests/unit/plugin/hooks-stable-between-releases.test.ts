import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// #945: Codex asks a developer to trust a plugin's hooks again whenever a hook, or a script
// it runs, changes. A version, date or build id written into runtime/hooks/ would change on
// every release and make Codex ask every time. Fixed constants are listed here on purpose.
const ALLOWED_DATES = new Set(['2027-02-01']);
const ALLOWED_VERSIONS = new Set(['1.117.0']);

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : [path];
  });
}

describe('hook scripts stay the same between releases (#945)', () => {
  const root = 'runtime/hooks';
  const version = (JSON.parse(readFileSync('package.json', 'utf8')) as { version: string }).version;
  const scripts = files(root);

  it('finds the hook scripts', () => {
    expect(scripts.length).toBeGreaterThan(10);
  });

  it('holds no release version, build id, commit hash or unlisted date', () => {
    const problems: string[] = [];
    for (const path of scripts) {
      const text = readFileSync(path, 'utf8');
      if (text.includes(version)) problems.push(`${path} contains the release version ${version}`);
      if (/__(?:VERSION|BUILD_ID|BUILD_DATE|COMMIT)__|BUILD_ID/.test(text)) {
        problems.push(`${path} contains a build placeholder`);
      }
      if (/\b[0-9a-f]{40}\b/.test(text)) problems.push(`${path} contains a commit hash`);
      for (const date of text.match(/\b20\d{2}-\d{2}-\d{2}\b/g) ?? []) {
        if (!ALLOWED_DATES.has(date)) problems.push(`${path} contains the date ${date}`);
      }
      for (const found of text.match(/\b\d+\.\d+\.\d+\b/g) ?? []) {
        if (!ALLOWED_VERSIONS.has(found)) problems.push(`${path} contains the version ${found}`);
      }
    }
    expect(problems).toEqual([]);
  });
});
