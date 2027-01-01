import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createDecisionCommand } from '@/cli/commands/decision.js';
import {
  createPendingDecision,
  readPendingContractPacket,
  resolvePendingDecision,
} from '@/decisions/authoring.js';
import { recordRatingAgentStart } from '@/decisions/rating-agents.js';
import { openFeatureChange } from '@/feature-evidence/stage-ledger.js';

import { runScript } from '../_helpers/run-script.js';

const CREATE = 'runtime/base/skills/decision/scripts/create.mjs';
const RESOLVE = 'runtime/base/skills/decision/scripts/resolve.mjs';

const EVAL_TITLE =
  'The goal changed mid-build. Update the frozen spec and re-freeze, or keep it as-is?';

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'paqad-earlier-scripts-'));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const question = {
  category: 'finding.triage',
  title: 'Which colour should the banner use',
  context: 'Why this came up',
  options: [
    { option_key: 'a', label: 'Fix A' },
    { option_key: 'b', label: 'Fix B' },
  ],
};

function answered(): string {
  const { id } = createPendingDecision(root, question);
  resolvePendingDecision(root, id, 'b', 'Matches the brand');
  return id;
}

describe('the decision skill scripts', () => {
  it('AC-6 AC-19 resolve.mjs refuses a required packet and leaves the file byte-identical', () => {
    answered();
    const { id, path } = createPendingDecision(root, question);
    const before = readFileSync(path, 'utf8');
    const result = runScript(RESOLVE, [root, id, 'a']);
    expect(result.status).toBe(1);
    expect(result.stderr.trim()).toBe(
      `This question has earlier answers to check first. Run paqad-ai decision check ${id}.`,
    );
    expect(readFileSync(path, 'utf8')).toBe(before);
  });

  it('AC-51 AC-59 create.mjs lists the titles on a reworded question, as the CLI does', () => {
    const { id } = createPendingDecision(root, { ...question, title: EVAL_TITLE });
    resolvePendingDecision(root, id, 'b', 'The spec moved');
    const result = runScript(CREATE, [
      root,
      '--category',
      'finding.triage',
      '--title',
      'Update frozen spec to cover refunds, or keep it?',
      '--context',
      'Now',
      '--option',
      'a=Fix A',
      '--option',
      'b=Fix B',
    ]);
    expect(result.status).toBe(0);
    const output = JSON.parse(result.stdout);
    expect(output.earlier_check.required).toBe(true);
    expect(output.earlier_check.titles).toEqual([
      { id, category: 'finding.triage', question: EVAL_TITLE },
    ]);
    expect(output.earlier_check.method).toContain('Treat shared wording as no evidence');
    expect(output.earlier_check).not.toHaveProperty('candidates');
  });

  it('AC-51 create.mjs prints id, path and the rating step with no earlier answer', () => {
    const result = runScript(CREATE, [
      root,
      '--category',
      'finding.triage',
      '--title',
      question.title,
      '--context',
      'Now',
      '--option',
      'a=Fix A',
      '--option',
      'b=Fix B',
    ]);
    expect(Object.keys(JSON.parse(result.stdout)).sort()).toEqual(['id', 'path', 'score_check']);
  });
});

describe('the script and the command are one road', () => {
  const SES = 'ses_one_road';
  const args = (category: string) => [
    '--category',
    category,
    '--title',
    'Where are drafts kept?',
    '--context',
    'Drafts need a home.',
    '--option',
    'db=Database',
    '--option',
    'file=File',
    '--recommendation',
    'db',
  ];

  beforeEach(() => {
    vi.stubEnv('SE_SESSION', SES);
    vi.stubEnv('SE_AGENT_ID', '');
    vi.stubEnv('SE_WORKSTREAM', 'ws-1');
    openFeatureChange(root, SES, { adapter: 'claude-code', title: 'Drafts', ulidSeed: 5 });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    process.exitCode = undefined;
  });

  async function command(...given: string[]): Promise<{ out: string; error: string }> {
    const printed = { out: '', error: '' };
    vi.spyOn(console, 'log').mockImplementation((line: unknown) => void (printed.out += line));
    vi.spyOn(console, 'error').mockImplementation((line: unknown) => void (printed.error += line));
    await createDecisionCommand().parseAsync([...given, '--project-root', root], { from: 'user' });
    return printed;
  }

  function packetOf(output: string): object {
    const { id } = JSON.parse(output) as { id: string };
    const packet = readPendingContractPacket(root, id)!;
    rmSync(join(root, '.paqad/decisions/pending', `${id}.json`));
    return JSON.parse(
      JSON.stringify(packet)
        .replaceAll(id, '<id>')
        .replace(/\d{4}-\d{2}-\d{2}T[\d:.]+Z/gu, '<time>'),
    ) as object;
  }

  it('AC-6, AC-64: both open the same rated packet of the same change', async () => {
    const byScript = packetOf(runScript(CREATE, [root, ...args('architecture-path')]).stdout);
    const byCommand = packetOf((await command('create', ...args('architecture-path'))).out);
    expect(byScript).toEqual(byCommand);
    expect(byScript).toMatchObject({
      score_check: { status: 'required' },
      change: expect.stringMatching(/\S/u),
      workstream: 'ws-1',
    });
  });

  it('takes the session from its flag, as the command does', () => {
    vi.stubEnv('SE_SESSION', 'another-session');
    const made = runScript(CREATE, [root, ...args('architecture-path'), '--session', SES]);
    expect(packetOf(made.stdout)).toHaveProperty('change');
  });

  it('refuses an unknown category with the same words', async () => {
    const byScript = runScript(CREATE, [root, ...args('product')]);
    expect(byScript.status).toBe(1);
    expect(byScript.stderr).toContain('Unknown category "product". Did you mean');
    expect(byScript.stderr.trim()).toBe((await command('create', ...args('product'))).error);
  });

  it('INV-3: the choice finder answers nothing, on either road', async () => {
    const { id } = JSON.parse(runScript(CREATE, [root, ...args('architecture-path')]).stdout);
    recordRatingAgentStart(root, {
      kind: 'choice-finder',
      agentId: 'finder-1',
      payload: { session_id: SES },
    });
    vi.stubEnv('SE_AGENT_ID', 'finder-1');
    const byScript = runScript(RESOLVE, [root, id, 'db', 'Why not', '--early', 'now']);
    expect(byScript.status).toBe(1);
    expect(byScript.stderr).toContain('The choice finder cannot answer a question');
    expect(byScript.stderr.trim()).toBe((await command('resolve', id, 'db')).error);
    expect(readPendingContractPacket(root, id)).not.toBeNull();
  });
});

describe('standing answers through the skill scripts', () => {
  function always(env: Record<string, string> = {}): ReturnType<typeof runScript> {
    const { id } = createPendingDecision(root, question);
    return runScript(RESOLVE, [root, id, 'a', 'Keep it', '--always'], { env });
  }

  const createArgs = (...extra: string[]): string[] => [
    root,
    '--category',
    question.category,
    '--title',
    question.title,
    '--context',
    question.context,
    '--option',
    'a=Fix A',
    '--option',
    'b=Fix B',
    ...extra,
  ];

  it('AC-10 resolve.mjs refuses a stage agent before anything changes', () => {
    const result = always({ SE_AGENT_ID: 'agent-1' });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('A stage agent cannot');
  });

  it('AC-51 create.mjs prints the reused shape, and --ask-anyway opens a pending packet', () => {
    const set = always({ SE_AGENT_ID: '' });
    expect(set.status).toBe(0);
    const ruleId = JSON.parse(set.stdout).standing_answer as string;

    const reused = runScript(CREATE, createArgs());
    expect(reused.status).toBe(0);
    expect(JSON.parse(reused.stdout)).toMatchObject({
      reused: true,
      chosen: 'a',
      label: 'Fix A',
      match: 'standing',
    });
    expect(JSON.parse(reused.stdout).say).toContain(ruleId);

    const anyway = JSON.parse(runScript(CREATE, createArgs('--ask-anyway')).stdout);
    expect(anyway).not.toHaveProperty('reused');
    expect(anyway.path).toContain('pending');
  });
});
