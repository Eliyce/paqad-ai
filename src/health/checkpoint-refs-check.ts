import { execa } from 'execa';

import type { HealthCheckResult } from '@/core/types/health.js';
import { CHECKPOINT_REF_ROOT } from '@/stage-evidence/checkpoint.js';

export const CHECKPOINT_REFS_CHECK = 'checkpoint-refs';
export const REMOTE_REFS_TIMEOUT_MS = 10_000;

const LOCAL_TIMEOUT_MS = 5_000;
const SAMPLE_CHECKPOINT_REF = `${CHECKPOINT_REF_ROOT}/01ARZ3NDEKTSV4RRFFQ69G5FAV/development`;
const TRUE_VALUES = new Set(['', 'true', 'yes', 'on', '1']);

export interface CheckpointRefsHealthOptions {
  remotes?: boolean;
  timeoutMs?: number;
}

export interface RemoteConfigRisk {
  remote: string;
  key: string;
  value: string;
}

interface GitRun {
  ok: boolean;
  stdout: string;
  timedOut: boolean;
}

async function git(projectRoot: string, args: readonly string[], timeout: number): Promise<GitRun> {
  try {
    const result = await execa('git', [...args], {
      cwd: projectRoot,
      reject: false,
      timeout,
      stdin: 'ignore',
      stderr: 'ignore',
      windowsHide: true,
      env: { GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' },
    });
    return {
      ok: result.exitCode === 0 && result.timedOut !== true,
      stdout: typeof result.stdout === 'string' ? result.stdout : '',
      timedOut: result.timedOut === true,
    };
  } catch {
    return { ok: false, stdout: '', timedOut: false };
  }
}

function globMatches(pattern: string, ref: string): boolean {
  const source = pattern
    .split('*')
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*');
  return new RegExp(`^${source}$`).test(ref);
}

export function refspecReachesCheckpoints(refspec: string): boolean {
  if (refspec.startsWith('^')) return false;
  const body = refspec.replace(/^\+/, '');
  return body.split(':').some((side) => {
    if (side === '') return false;
    if (side.includes('*')) return globMatches(side, SAMPLE_CHECKPOINT_REF);
    return side === 'refs/paqad' || side.startsWith('refs/paqad/');
  });
}

export function remoteConfigRisks(configText: string): RemoteConfigRisk[] {
  const risks: RemoteConfigRisk[] = [];
  for (const entry of configText.split('\0')) {
    if (entry === '') continue;
    const newline = entry.indexOf('\n');
    const key = newline === -1 ? entry : entry.slice(0, newline);
    const value = newline === -1 ? '' : entry.slice(newline + 1);
    const match = /^remote\.(.+)\.(mirror|push|fetch)$/i.exec(key);
    if (!match) continue;
    const remote = match[1]!;
    const setting = match[2]!.toLowerCase();
    const risky =
      setting === 'mirror'
        ? TRUE_VALUES.has(value.trim().toLowerCase())
        : refspecReachesCheckpoints(value.trim());
    if (risky) risks.push({ remote, key: `remote.${remote}.${setting}`, value: value.trim() });
  }
  return risks;
}

function result(
  status: HealthCheckResult['status'],
  detail: string,
  remediation?: string,
): HealthCheckResult {
  return {
    name: CHECKPOINT_REFS_CHECK,
    status,
    detail,
    ...(remediation ? { remediation } : {}),
  };
}

async function remoteHeldRefs(
  projectRoot: string,
  remote: string,
  timeout: number,
): Promise<{ remote: string; refs: string[] | null; timedOut: boolean }> {
  const listed = await git(projectRoot, ['ls-remote', '--refs', remote, 'refs/paqad/*'], timeout);
  if (!listed.ok) return { remote, refs: null, timedOut: listed.timedOut };
  const refs = listed.stdout
    .split('\n')
    .map((line) => line.split('\t')[1]?.trim() ?? '')
    .filter((ref) => ref.startsWith('refs/paqad/'));
  return { remote, refs, timedOut: false };
}

async function remoteChecks(projectRoot: string, timeout: number): Promise<HealthCheckResult[]> {
  const listed = await git(projectRoot, ['remote'], LOCAL_TIMEOUT_MS);
  const remotes = listed.ok
    ? listed.stdout
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line !== '')
    : [];
  if (remotes.length === 0) {
    return [result('pass', 'No git remote is configured, so no remote holds checkpoint refs.')];
  }
  const answers = await Promise.all(
    remotes.map((remote) => remoteHeldRefs(projectRoot, remote, timeout)),
  );
  const results: HealthCheckResult[] = [];
  for (const answer of answers) {
    if (answer.refs === null) {
      results.push(
        result(
          'info',
          answer.timedOut
            ? `Remote ${answer.remote} did not answer within ${Math.round(timeout / 1000)} s, so it was not checked for refs/paqad/ refs.`
            : `Remote ${answer.remote} could not be reached, so it was not checked for refs/paqad/ refs.`,
        ),
      );
    } else if (answer.refs.length > 0) {
      results.push(
        result(
          'warning',
          `Remote ${answer.remote} holds ${answer.refs.length} paqad ref(s) that should stay local: ${answer.refs.join(', ')}.`,
          `Delete them from the remote with git push ${answer.remote} --delete <ref>, and check how they were pushed.`,
        ),
      );
    }
  }
  if (results.length === 0) {
    results.push(result('pass', `No remote holds refs/paqad/ refs (${remotes.join(', ')}).`));
  }
  return results;
}

export async function checkpointRefsHealth(
  projectRoot: string,
  options: CheckpointRefsHealthOptions = {},
): Promise<HealthCheckResult[]> {
  const inside = await git(projectRoot, ['rev-parse', '--is-inside-work-tree'], LOCAL_TIMEOUT_MS);
  if (!inside.ok || inside.stdout.trim() !== 'true') {
    return [result('pass', 'Not a git repository, so no checkpoint refs are kept.')];
  }
  const config = await git(
    projectRoot,
    ['config', '-z', '--get-regexp', '^remote\\..*\\.(mirror|push|fetch)$'],
    LOCAL_TIMEOUT_MS,
  );
  const risks = remoteConfigRisks(config.ok ? config.stdout : '');
  const results: HealthCheckResult[] = risks.map((risk) =>
    result(
      'warning',
      `${risk.key} = ${risk.value} would send paqad checkpoint refs (refs/paqad/) to remote ${risk.remote}.`,
      risk.key.endsWith('.mirror')
        ? `Turn off mirroring for ${risk.remote} (git config --unset ${risk.key}), or push branches by name.`
        : `Narrow ${risk.key} to the refs you mean to share, for example refs/heads/*.`,
    ),
  );
  if (options.remotes === true) {
    results.push(...(await remoteChecks(projectRoot, options.timeoutMs ?? REMOTE_REFS_TIMEOUT_MS)));
  } else if (results.length === 0) {
    results.push(
      result(
        'pass',
        'No remote is set to push or fetch refs/paqad/. Run paqad-ai doctor --check-remotes to ask the remotes too.',
      ),
    );
  }
  return results;
}
