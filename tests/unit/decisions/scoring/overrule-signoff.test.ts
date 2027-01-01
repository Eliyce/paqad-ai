import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createDecisionCommand } from '@/cli/commands/decision.js';
import { createPendingDecision, resolvePendingDecision } from '@/decisions/authoring.js';
import { findEarlierQuestions } from '@/decisions/earlier-answers.js';
import { overruleDecision, overruledBy, reviewOf } from '@/decisions/overrule.js';
import { AI_SIGNER, writeAiSignoff } from '@/decisions/scoring/signoff.js';

function values(node: unknown, found: unknown[] = []): unknown[] {
  if (Array.isArray(node)) node.forEach((item) => values(item, found));
  else if (typeof node === 'object' && node !== null)
    Object.values(node).forEach((item) => values(item, found));
  else found.push(node);
  return found;
}

describe('AC-23 an overrule links to the old AI answer and lens 1 reads it next time', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'paqad-overrule-'));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
    delete process.env.SE_AGENT_ID;
    vi.restoreAllMocks();
  });

  const QUESTION = 'Should exports include archived orders in the nightly file?';

  function aiAnswered(): string {
    const { id } = createPendingDecision(root, {
      category: 'intake.requirement',
      title: QUESTION,
      context: 'It changes which rows appear.',
      options: [
        { option_key: 'include', label: 'Include archived orders' },
        { option_key: 'exclude', label: 'Exclude archived orders' },
      ],
      change: 'chg-1',
    });
    resolvePendingDecision(root, id, 'include', 'auto', {
      decidedBy: { kind: 'ai', agent: 'paqad-auto' },
    });
    return id;
  }

  it('writes a new human answer that links to the old one and never edits the old file', () => {
    const old = aiAnswered();
    const oldPath = join(root, '.paqad/decisions/resolved', `${old}.json`);
    const before = readFileSync(oldPath, 'utf8');
    expect(reviewOf(root, JSON.parse(before) as never)).toBe('not reviewed');
    const result = overruleDecision(root, old, 'exclude', 'Archived rows are noise.');
    expect(readFileSync(oldPath, 'utf8')).toBe(before);
    const next = JSON.parse(readFileSync(result.path, 'utf8')) as Record<string, unknown> & {
      human_response: { responded_by: string };
    };
    expect(next).toMatchObject({
      overrules: old,
      chosen: 'exclude',
      change: 'chg-1',
      decided_by: { kind: 'human' },
      status: 'resolved',
    });
    expect(next.human_response.responded_by).toBe('human');
    expect(next.review).toBeUndefined();
    expect(overruledBy(root, old)).toBe(result.id);
    expect(reviewOf(root, JSON.parse(before) as never)).toBe('overruled');
  });

  it('is read by lens 1 next time, while the AI answer stays out', () => {
    const old = aiAnswered();
    const query = { question: QUESTION, excludeId: 'D-NONE', category: 'intake.requirement' };
    expect(findEarlierQuestions(root, query)).toEqual([]);
    const result = overruleDecision(root, old, 'exclude', '');
    const found = findEarlierQuestions(root, query);
    expect(found.map((entry) => entry.id)).toEqual([result.id]);
    expect(found[0].chosen).toBe('exclude');
  });

  it('refuses a person answer, an unknown option, the same option, a second overrule and an agent', () => {
    const human = createPendingDecision(root, {
      category: 'intake.requirement',
      title: 'Another question to settle first today?',
      context: 'c',
      options: [
        { option_key: 'a', label: 'A' },
        { option_key: 'b', label: 'B' },
      ],
    }).id;
    resolvePendingDecision(root, human, 'a', '', { decidedBy: { kind: 'human' } });
    expect(() => overruleDecision(root, human, 'b', '')).toThrow(/Only an AI answer is overruled/);
    const old = aiAnswered();
    expect(() => overruleDecision(root, old, 'zzz', '')).toThrow(/not one of/);
    expect(() => overruleDecision(root, old, 'include', '')).toThrow(/Pick another option/);
    overruleDecision(root, old, 'exclude', '');
    expect(() => overruleDecision(root, old, 'exclude', '')).toThrow(/already overruled/);
    expect(() =>
      overruleDecision(root, 'D-01JNOPE00000000000000000000'.slice(0, 29), 'a', ''),
    ).toThrow();
    process.env.SE_AGENT_ID = 'agent-1';
    expect(() => overruleDecision(root, old, 'exclude', '')).toThrow(/stage agent cannot/);
  });

  it('runs from the command line', async () => {
    const old = aiAnswered();
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createDecisionCommand().parseAsync(
      ['overrule', old, 'exclude', 'noise', '--project-root', root],
      { from: 'user' },
    );
    expect(JSON.parse(String(log.mock.calls[0][0]))).toMatchObject({
      overrules: old,
      chosen: 'exclude',
    });
  });
});

describe('AC-22 the AI sign-off is a decision file that lists every invariant', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'paqad-signoff-'));
    mkdirSync(join(root, '.paqad/decisions/resolved'), { recursive: true });
  });

  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('names the Adjudicator (AI), lists each invariant and marks the answer as AI', () => {
    const invariants = [
      { invariant_id: 'INV-1', statement: 'Nothing writes outside the project.' },
      { invariant_id: 'INV-2', statement: 'No agent writes human.' },
    ];
    const { path } = writeAiSignoff(root, {
      change: 'chg-1',
      specId: 'spec-1',
      invariants,
      model: 'opus',
    });
    const file = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown> & {
      context: string;
    };
    expect(AI_SIGNER).toBe('Adjudicator (AI)');
    expect(file.context).toContain('Adjudicator (AI)');
    expect(file.context).toContain('- INV-1: Nothing writes outside the project.');
    expect(file.context).toContain('- INV-2: No agent writes human.');
    expect(file.invariants).toEqual(invariants);
    expect(file).toMatchObject({
      change: 'chg-1',
      chosen: 'sign',
      review: 'not reviewed',
      decided_by: { kind: 'ai', agent: 'paqad-adjudicator', model: 'opus' },
    });
    expect(values(file)).not.toContain('human');
  });

  it('AC-62: lists the choices of the spec beside the invariants', () => {
    const { path } = writeAiSignoff(root, {
      change: 'chg-1',
      specId: 'spec-1',
      invariants: [],
      choices: ['CH-1: Small. Source: request.'],
    });
    expect((JSON.parse(readFileSync(path, 'utf8')) as { context: string }).context).toContain(
      '- CH-1: Small. Source: request.',
    );
  });

  it('says so when the spec has no invariants', () => {
    const { path } = writeAiSignoff(root, { change: 'chg-1', specId: 'spec-1', invariants: [] });
    expect((JSON.parse(readFileSync(path, 'utf8')) as { context: string }).context).toContain(
      'lists no invariants',
    );
  });
});

describe('AC-24 no record an agent makes says human', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'paqad-nohuman-'));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
    delete process.env.SE_AGENT_ID;
    delete process.env.PAQAD_DECIDED_BY;
  });

  function answerAs(env: Record<string, string>): Record<string, unknown> {
    const { id } = createPendingDecision(root, {
      category: 'intake.requirement',
      title: `Question for ${JSON.stringify(env)} to answer?`,
      context: 'c',
      options: [
        { option_key: 'a', label: 'A' },
        { option_key: 'b', label: 'B' },
      ],
    });
    Object.assign(process.env, env);
    const { path } = resolvePendingDecision(root, id, 'a', 'because');
    return JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
  }

  it('writes AI, not human, when a stage agent or the AI flag answers', () => {
    for (const env of [{ SE_AGENT_ID: 'agent-7' }, { PAQAD_DECIDED_BY: 'ai' }]) {
      const file = answerAs(env);
      expect(values(file)).not.toContain('human');
      expect(file.decided_by).toMatchObject({ kind: 'ai' });
      delete process.env.SE_AGENT_ID;
      delete process.env.PAQAD_DECIDED_BY;
    }
  });

  it('still says human for a person at the keyboard', () => {
    const file = answerAs({});
    expect(file.decided_by).toEqual({ kind: 'human' });
  });
});
