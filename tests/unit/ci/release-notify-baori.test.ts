import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';

type Step = { name?: string; uses?: string; run?: string; env?: Record<string, string> };
type Job = {
  needs?: string | string[];
  if?: string;
  'timeout-minutes'?: number;
  permissions?: Record<string, string>;
  steps: Step[];
};

const workflow = parse(readFileSync('.github/workflows/release.yml', 'utf8')) as {
  jobs: Record<string, Job>;
};
const notify = workflow.jobs['notify-baori']!;
const sendStep = notify.steps[0]!;
const DISPATCH_URL = 'https://api.github.com/repos/baori-ai/baori/dispatches';
const NOTES = 'Release type: minor\n\n- Say "hello" to the new `paqad-ai` flag\n- A back\\slash';
const dirs: string[] = [];

afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function stub(dir: string, name: string, body: string): void {
  const file = join(dir, name);
  writeFileSync(file, `#!/usr/bin/env bash\n${body}\n`);
  chmodSync(file, 0o755);
}

function runSend(token: string, status = '204') {
  const dir = mkdtempSync(join(tmpdir(), 'paqad-notify-baori-'));
  dirs.push(dir);
  stub(
    dir,
    'gh',
    'printf "%s\\n" "$@" > "$STUB_DIR/gh-args"\nprintf "%s" "$GH_TOKEN" > "$STUB_DIR/gh-token"\nprintf "%s" "$STUB_NOTES"',
  );
  stub(
    dir,
    'curl',
    [
      'printf "%s\\n" "$@" > "$STUB_DIR/curl-args"',
      'while [ "$#" -gt 0 ]; do',
      '  case "$1" in',
      '    --data) cp "${2#@}" "$STUB_DIR/curl-body"; shift ;;',
      '    -o) printf "%s" \'{"message":"stub"}\' > "$2"; shift ;;',
      '  esac',
      '  shift',
      'done',
      'printf "%s" "$STUB_STATUS"',
    ].join('\n'),
  );
  const result = spawnSync('bash', ['-c', sendStep.run!], {
    encoding: 'utf8',
    env: {
      PATH: `${dir}:${process.env.PATH}`,
      STUB_DIR: dir,
      STUB_NOTES: NOTES,
      STUB_STATUS: status,
      RUNNER_TEMP: dir,
      GITHUB_REPOSITORY: 'Eliyce/paqad-ai',
      GH_TOKEN: 'release-token',
      BAORI_DISPATCH_TOKEN: token,
      VERSION: '1.137.0',
    },
  });
  const read = (name: string) =>
    existsSync(join(dir, name)) ? readFileSync(join(dir, name), 'utf8') : undefined;
  return { ...result, read };
}

describe('the release workflow tells Baori a version was published', () => {
  it('AC-1: runs after release and tags, only when a version was published', () => {
    expect(notify.needs).toEqual(['release', 'tags']);
    expect(notify.if).toBe(
      "needs.release.outputs.published == 'true' && needs.release.outputs.version != ''",
    );
  });

  it('AC-2 INV-3: keeps least privilege, a short timeout and no third-party action', () => {
    expect(notify.permissions).toEqual({ contents: 'read' });
    expect(notify['timeout-minutes']).toBe(5);
    expect(notify.steps).toHaveLength(1);
    for (const step of notify.steps) expect(step.uses).toBeUndefined();
  });

  it('AC-3: passes every value through env, never by interpolating into the script', () => {
    expect(sendStep.run).not.toContain('${{');
    expect(sendStep.env).toEqual({
      BAORI_DISPATCH_TOKEN: '${{ secrets.BAORI_DISPATCH_TOKEN }}',
      GH_TOKEN: '${{ secrets.GH_RELEASE_TOKEN }}',
      VERSION: '${{ needs.release.outputs.version }}',
    });
  });

  it('INV-2: no other job waits on it, so its failure never blocks the release', () => {
    for (const [name, job] of Object.entries(workflow.jobs)) {
      if (name === 'notify-baori') continue;
      expect([job.needs ?? []].flat()).not.toContain('notify-baori');
    }
  });

  it('AC-7: the release docs name the secret, the repository and the permission it needs', () => {
    const docs = readFileSync('docs/RELEASE-WORKFLOW.md', 'utf8');
    expect(docs).toContain('`BAORI_DISPATCH_TOKEN`');
    expect(docs).toContain('`baori-ai/baori`');
    expect(docs).toContain('Contents set to Read and write');
  });

  describe.skipIf(process.platform === 'win32')('the send step', () => {
    it('AC-4: posts paqad-release with the version and the release notes to baori-ai/baori', () => {
      const result = runSend('baori-token');
      expect(result.status, result.stdout + result.stderr).toBe(0);
      expect(result.read('gh-args')).toBe(
        'release\nview\nv1.137.0\n--repo\nEliyce/paqad-ai\n--json\nbody\n-q\n.body\n',
      );
      expect(result.read('gh-token')).toBe('release-token');
      const args = result.read('curl-args')!.split('\n');
      expect(args).toContain(DISPATCH_URL);
      expect(args).toContain('POST');
      expect(args).toContain('Authorization: Bearer baori-token');
      expect(JSON.parse(result.read('curl-body')!)).toEqual({
        event_type: 'paqad-release',
        client_payload: { version: '1.137.0', notes: NOTES },
      });
      expect(result.stdout).toContain('Told baori-ai/baori that paqad v1.137.0 was published.');
    });

    it('AC-5 INV-1: warns and exits 0 without calling Baori when the secret is missing', () => {
      const result = runSend('');
      expect(result.status, result.stdout + result.stderr).toBe(0);
      expect(result.stdout).toContain('::warning::Baori was not told about paqad v1.137.0');
      expect(result.stdout).toContain('BAORI_DISPATCH_TOKEN is not set');
      expect(result.read('curl-args')).toBeUndefined();
      expect(result.read('gh-args')).toBeUndefined();
    });

    it('AC-6: fails with the HTTP status when Baori does not answer 204', () => {
      const result = runSend('baori-token', '422');
      expect(result.status).toBe(1);
      expect(result.stdout).toContain('::error::Baori was not told about paqad v1.137.0');
      expect(result.stdout).toContain('answered HTTP 422');
      expect(result.stdout + result.stderr).not.toContain('baori-token');
    });
  });
});
