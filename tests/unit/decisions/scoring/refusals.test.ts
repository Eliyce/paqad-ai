import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createPendingDecision, resolvePendingDecision } from '@/decisions/authoring.js';
import { assertMarkedAsAi } from '@/decisions/ai-answer.js';
import { adjudicate } from '@/decisions/scoring/adjudicate.js';
import { recordAutoAtStart } from '@/decisions/scoring/auto.js';
import { takeAutoPick } from '@/decisions/scoring/auto-pick.js';
import { uncommittedDecisionFiles } from '@/decisions/scoring/commit-check.js';
import { evidenceProblem } from '@/decisions/scoring/evidence.js';
import { assertShownTextFits } from '@/decisions/scoring/limits.js';
import { scoreDecision } from '@/decisions/scoring/score-check.js';

import { improveThenRate, option, scoreFile } from './fixtures.js';

const WEAK = { 5: { answers: ['no', 'no', 'yes', 'yes', 'yes'] as const, short: 'Adds a call' } };
const CHANGE = 'change-refusals';

describe('AC-25 the thirteen refusals each stop one thing', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'paqad-refusals-'));
    mkdirSync(join(root, '.paqad/configs'), { recursive: true });
    writeFileSync(join(root, 'package.json'), '{\n  "name": "x"\n}\n');
    writeFileSync(join(root, 'notes.txt'), 'something findable\n');
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
    delete process.env.SE_AGENT_ID;
  });

  function open(title: string, category = 'architecture-path'): string {
    return createPendingDecision(root, {
      category,
      title,
      context: 'c',
      options: [
        { option_key: 'inline', label: 'In the review file' },
        { option_key: 'ledger', label: 'In the ledger' },
      ],
      change: CHANGE,
      scored: true,
    }).id;
  }

  const rate = (id: string, file: unknown) =>
    scoreDecision(root, id, file, { displayName: 'paqad' });
  const judge = { agentId: 'judge' };
  const none = { adjudicator: { agent: 'paqad-adjudicator' }, flips: [] };

  it('refusal 1: a lens, check, reason or evidence is missing', () => {
    const id = open('Where do results live one?');
    const noLens = scoreFile(option('inline'), option('ledger'));
    noLens.options[0].lenses.pop();
    expect(() => rate(id, noLens)).toThrow(/Lens 12 has no rating/);
    const noCheck = scoreFile(option('inline'), option('ledger'));
    noCheck.options[0].lenses[0].answers = ['yes', 'yes'];
    expect(() => rate(id, noCheck)).toThrow();
    const noReason = scoreFile(option('inline'), option('ledger'));
    noReason.options[0].lenses[0].reason = '';
    expect(() => rate(id, noReason)).toThrow(/reason/);
    const noEvidence = scoreFile(option('inline'), option('ledger'));
    noEvidence.options[0].lenses[0].evidence = [];
    expect(() => rate(id, noEvidence)).toThrow();
  });

  it('refusal 2: evidence that does not exist', () => {
    const id = open('Where do results live two?');
    const file = scoreFile(option('inline'), option('ledger'));
    file.options[0].lenses[1].evidence = [{ kind: 'file', path: 'src/ghost.ts', line: 1 }];
    expect(() => rate(id, file)).toThrow(/does not exist/);
  });

  it('refusal 3: a nothing found claim that a re-run search contradicts', () => {
    expect(evidenceProblem(root, { kind: 'nothing_found', search: 'findable' })).toMatch(
      /finds it at notes\.txt:1/,
    );
  });

  it('refusal 4: an agent supplied score, recommendation or its own Recommended by', () => {
    const id = open('Where do results live four?');
    const file = { ...scoreFile(option('inline'), option('ledger')), recommendation: 'inline' };
    expect(() => rate(id, file)).toThrow(/only the script writes/);
    const text = scoreFile(option('inline'), option('ledger'));
    text.options[0].lenses[1].reason = 'Recommended by paqad.';
    expect(() => rate(id, text)).toThrow(/Only the script writes that line/);
  });

  it('refusal 5: a fourth retry, or a rise nobody earned', () => {
    const id = open('Where do results live five?');
    rate(id, scoreFile(option('inline', WEAK), option('ledger')));
    expect(() => rate(id, scoreFile(option('inline'), option('ledger')))).toThrow(
      /until a new improvement is saved/,
    );
    for (let index = 1; index <= 3; index += 1) {
      improveThenRate(
        root,
        id,
        scoreFile(option('inline', WEAK), option('ledger')),
        `try ${index}`,
      );
    }
    expect(() =>
      improveThenRate(root, id, scoreFile(option('inline', WEAK), option('ledger')), 'again'),
    ).toThrow(/fourth improvement is refused/);
  });

  it('refusal 6: answering a scored question before it has its stars', () => {
    const id = open('Where do results live six?');
    expect(() => resolvePendingDecision(root, id, 'inline')).toThrow(
      /must be rated before it is answered/,
    );
  });

  it('refusal 7: a reason that argues from build effort', () => {
    const id = open('Where do results live seven?');
    const file = scoreFile(option('inline'), option('ledger'));
    file.options[0].lenses[2].reason = 'Quicker to build than the rest.';
    expect(() => rate(id, file)).toThrow(/argues from build effort/);
  });

  it('refusal 8: a question, a name or a line that is too long', () => {
    expect(() => assertShownTextFits('q'.repeat(71), [])).toThrow(/limit is 70/);
    expect(() => assertShownTextFits('Q?', [{ name: 'n'.repeat(41), line: 'x' }])).toThrow(
      /limit is 40/,
    );
    expect(() => assertShownTextFits('Q?', [{ name: 'n', line: 'l'.repeat(61) }])).toThrow(
      /limit is 60/,
    );
  });

  it('refusal 9: a decision file that is not committed when the PR opens', async () => {
    execFileSync('git', ['init', '-q'], { cwd: root });
    const id = open('Where do results live nine?');
    const shell = {
      run: async (command: string, args: string[]) => ({
        stdout: execFileSync(command, args, { cwd: root, encoding: 'utf8' }),
        stderr: '',
        exitCode: 0,
      }),
    };
    expect(await uncommittedDecisionFiles(root, CHANGE, shell)).toEqual([
      `.paqad/decisions/pending/${id}.json`,
    ]);
  });

  it('refusal 10: auto is off, or was switched on after the change started', () => {
    const id = open('Where do results live ten?');
    rate(id, scoreFile(option('inline'), option('ledger')));
    adjudicate(root, id, none, judge);
    expect(takeAutoPick(root, id)).toMatchObject({ taken: false });
    recordAutoAtStart(root, CHANGE);
    writeFileSync(join(root, '.paqad/configs/decisions.yaml'), 'schema_version: 1\nauto: true\n');
    expect(takeAutoPick(root, id)).toMatchObject({ taken: false });
  });

  it('refusal 11: the Adjudicator raised or rated it, or adds a yes', () => {
    const id = open('Where do results live eleven?');
    process.env.SE_AGENT_ID = 'rater';
    rate(id, scoreFile(option('inline'), option('ledger')));
    delete process.env.SE_AGENT_ID;
    expect(() => adjudicate(root, id, none, { agentId: 'rater' })).toThrow(
      /raised, improved or rated this question itself/,
    );
    expect(() => adjudicate(root, id, { ...none, pick: 'inline' }, judge)).toThrow(
      /never adds a yes/,
    );
  });

  it('refusal 12: a sensitive or below-4 answer saved as AI', () => {
    const sensitive = open('Lower the bar for this folder?', 'quality.ratchet_exception');
    rate(sensitive, scoreFile(option('inline'), option('ledger')));
    expect(() =>
      resolvePendingDecision(root, sensitive, 'inline', '', {
        decidedBy: { kind: 'ai', agent: 'x' },
      }),
    ).toThrow(/only a person answers it/);
    const weak = open('Where do results live twelve?');
    rate(weak, scoreFile(option('inline', WEAK), option('ledger', WEAK)));
    expect(() =>
      resolvePendingDecision(root, weak, 'inline', '', { decidedBy: { kind: 'ai', agent: 'x' } }),
    ).toThrow(/below the bar of 4/);
  });

  it('refusal 13: an AI answer saved without being marked AI', () => {
    expect(() => assertMarkedAsAi('human')).toThrow(/marked as AI, never as human/);
    expect(() => assertMarkedAsAi('  ')).toThrow();
    expect(assertMarkedAsAi('paqad-agent')).toBe('paqad-agent');
  });
});
