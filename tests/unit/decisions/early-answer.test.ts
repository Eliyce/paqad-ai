import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createDecisionCommand } from '@/cli/commands/decision.js';
import { toPosixPath } from '@/core/path-utils.js';
import { resolvePauseDecision } from '@/dashboard/approvals.js';
import {
  addWriteInOption,
  answerPendingDecision,
  createPendingDecision,
  readPendingContractPacket,
  resolvePendingDecision,
} from '@/decisions/authoring.js';
import { checkDecision } from '@/decisions/earlier-answers.js';
import { takeAutoPick } from '@/decisions/scoring/auto-pick.js';
import { recordAutoAtStart } from '@/decisions/scoring/auto.js';

import { option, rateFirst, scoreFile } from './scoring/fixtures.js';

const MARKER = 'zebra-crossing-seven';
const WEAK = {
  5: { answers: ['no', 'no', 'yes', 'yes', 'yes'] as const, short: 'Adds a model call' },
};

describe('with auto on an answer waits for the end of the road', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'paqad-early-'));
    mkdirSync(join(root, '.paqad/configs'), { recursive: true });
    writeFileSync(join(root, 'package.json'), '{\n  "name": "x"\n}\n');
    writeFileSync(join(root, '.paqad/configs/decisions.yaml'), 'schema_version: 1\nauto: true\n');
    recordAutoAtStart(root, 'change-early');
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    process.exitCode = undefined;
  });

  function open(change = 'change-early'): string {
    return createPendingDecision(root, {
      category: 'architecture-path',
      title: 'Where should the recipe cards live?',
      context: 'Two places fit.',
      options: [
        { option_key: 'inline', label: 'In the book file' },
        { option_key: 'ledger', label: 'In the card file' },
      ],
      change,
      scored: true,
    }).id;
  }

  function rated(): string {
    const id = open();
    rateFirst(root, id, scoreFile(option('inline', WEAK as never), option('ledger')));
    return id;
  }

  const pendingFile = (id: string) =>
    readFileSync(join(root, '.paqad/decisions/pending', `${id}.json`), 'utf8');
  const resolvedFile = (id: string) =>
    readFileSync(join(root, '.paqad/decisions/resolved', `${id}.json`), 'utf8');
  const filesWith = (marker: string, dir = '.paqad'): string[] =>
    readdirSync(join(root, dir), { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name))
      .filter((path) => readFileSync(path, 'utf8').includes(marker))
      .map(toPosixPath);

  async function cli(...args: string[]): Promise<string> {
    const out: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((line) => void out.push(String(line)));
    vi.spyOn(console, 'error').mockImplementation((line) => void out.push(String(line)));
    await createDecisionCommand().parseAsync([...args, '--project-root', root], { from: 'user' });
    return out.join('\n');
  }

  it('AC-16 refuses an answer with steps left, prints both ways on and changes nothing', async () => {
    const id = rated();
    const before = pendingFile(id);
    const printed = await cli('resolve', id, 'ledger');
    expect(printed).toContain('Start paqad-improver');
    expect(printed).toContain(`paqad-ai decision resolve ${id} ledger --early '`);
    const other = await cli('resolve', id, 'other', '--other', "Joan's shelf");
    expect(other).toContain(`--other 'Joan'\\''s shelf' --early '`);
    expect(pendingFile(id)).toBe(before);
    expect(process.exitCode).toBe(1);
  });

  it("AC-16 the skill's own script refuses the same answer", () => {
    const id = rated();
    const run = spawnSync(
      'node',
      ['runtime/base/skills/decision/scripts/resolve.mjs', root, id, 'ledger'],
      { encoding: 'utf8' },
    );
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('--early');
    expect(existsSync(join(root, '.paqad/decisions/pending', `${id}.json`))).toBe(true);
  });

  it('AC-15 AC-83 saves an early answer with the step that was left, and its reason only locally', async () => {
    const id = rated();
    await cli('resolve', id, 'ledger', '--early', `The ${MARKER} closes today`);
    expect(JSON.parse(resolvedFile(id))).toMatchObject({
      chosen: 'ledger',
      early_answer: { step_left: 'improver', person_proven: false },
    });
    expect(filesWith(MARKER)).toEqual([
      expect.stringContaining('.paqad/ledger/paqad.decision-reuse/'),
    ]);
  });

  it('AC-15 takes an early answer in Approvals without a reason', () => {
    const id = rated();
    resolvePauseDecision(root, { decisionId: id, chosenOptionKey: 'ledger' });
    expect(JSON.parse(resolvedFile(id)).early_answer).toEqual({
      step_left: 'improver',
      person_proven: true,
    });
  });

  it('AC-15 refuses an early answer without a reason or from a stage agent', () => {
    const id = rated();
    expect(() => resolvePendingDecision(root, id, 'ledger', '', { early: ' ' })).toThrow(
      /needs a reason/,
    );
    vi.stubEnv('SE_AGENT_ID', 'agent-1');
    expect(() => resolvePendingDecision(root, id, 'ledger', '', { early: 'now' })).toThrow(
      /stage agent cannot answer a question early/,
    );
  });

  it('AC-17 shows the question with its stars and the step left when a rating agent fails', () => {
    const id = rated();
    expect(checkDecision(root, id)).toHaveProperty(
      'next_step.next',
      expect.stringMatching(/start one more.*--early.*Do not do its work yourself/),
    );
    const shown = checkDecision(root, id, "It didn't start");
    expect(shown).toMatchObject({ early: { step_left: 'improver', why: "It didn't start" } });
    const first = (shown as { question: { options: { line: string; resolve: string }[] } }).question
      .options[0];
    expect(first.line).toContain('★');
    expect(first.resolve).toMatch(/ --early 'It didn'\\''t start'$/);
  });

  it('AC-17 lets an unrated question be answered early and says it was not rated', () => {
    const id = open();
    expect(checkDecision(root, id, 'no assessor')).toHaveProperty('question');
    resolvePendingDecision(root, id, 'inline', '', { early: 'no assessor' });
    expect(JSON.parse(resolvedFile(id))).toMatchObject({
      score_check: { status: 'done', not_rated: 'answered early' },
      early_answer: { step_left: 'assessor' },
    });
  });

  it('AC-20 keeps the first answer and tells the second who answered and how to overrule', () => {
    const fixed = createPendingDecision(root, {
      category: 'delivery.open_pr',
      title: 'Open a pull request for this change?',
      context: 'c',
      options: [
        { option_key: 'yes', label: 'Yes' },
        { option_key: 'no', label: 'No' },
      ],
      recommendation: 'yes',
      change: 'change-early',
      fixed: true,
    }).id;
    expect(takeAutoPick(root, fixed).taken).toBe(true);
    const first = resolvedFile(fixed);
    expect(() => answerPendingDecision(root, fixed, 'no')).toThrow(
      /answered by paqad \(AI\).*decision overrule/,
    );
    expect(() => resolvePauseDecision(root, { decisionId: fixed, chosenOptionKey: 'no' })).toThrow(
      /already answered by paqad \(AI\)/,
    );
    expect(takeAutoPick(root, fixed).taken).toBe(false);
    expect(resolvedFile(fixed)).toBe(first);
    const person = rated();
    resolvePendingDecision(root, person, 'ledger', '', { early: 'now' });
    expect(() => resolvePendingDecision(root, person, 'inline')).toThrow(/answered by a person/);
  });

  it('AC-11 answers as before with auto off', () => {
    const id = open('another-change');
    rateFirst(root, id, scoreFile(option('inline', WEAK as never), option('ledger')));
    expect(addWriteInOption(root, id, 'Somewhere else')).toBe('other');
    resolvePendingDecision(root, id, 'other');
    expect(JSON.parse(resolvedFile(id)).early_answer).toBeUndefined();
    expect(readPendingContractPacket(root, id)).toBeNull();
  });
});
