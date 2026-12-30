import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  createPendingDecision,
  readPendingContractPacket,
  resolvePendingDecision,
} from '@/decisions/authoring.js';
import { adjudicate } from '@/decisions/scoring/adjudicate.js';
import { autoEligibility, recordAutoAtStart } from '@/decisions/scoring/auto.js';
import { takeAutoPick } from '@/decisions/scoring/auto-pick.js';
import { scoreDecision } from '@/decisions/scoring/score-check.js';
import { answerReusable } from '@/planning/decision-store.js';

import { option, scoreFile } from './fixtures.js';

const CHANGE = 'change-auto-1';
const WEAK = {
  5: { answers: ['no', 'no', 'yes', 'yes', 'yes'] as const, short: 'Adds a model call' },
};

describe('AC-19 AC-20 AC-21 auto takes the starred pick only when it may', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'paqad-auto-pick-'));
    mkdirSync(join(root, '.paqad/configs'), { recursive: true });
    writeFileSync(join(root, 'package.json'), '{\n  "name": "x"\n}\n');
    setAuto(true);
    recordAutoAtStart(root, CHANGE);
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
    delete process.env.PAQAD_AUTO_DECISIONS;
    delete process.env.SE_AGENT_ID;
  });

  function setAuto(value: boolean): void {
    writeFileSync(
      join(root, '.paqad/configs/decisions.yaml'),
      `schema_version: 1\nauto: ${value}\n`,
    );
  }

  function open(title: string, category = 'architecture-path', fixed = false): string {
    return createPendingDecision(root, {
      category,
      title,
      context: 'Pick where review results are kept.',
      options: [
        { option_key: 'inline', label: 'In the review file' },
        { option_key: 'ledger', label: 'In the ledger' },
      ],
      change: CHANGE,
      scored: !fixed,
      ...(fixed ? { fixed: true, recommendation: 'inline' } : {}),
    }).id;
  }

  const good = () =>
    scoreFile(
      option('inline'),
      option('ledger', { 3: { answers: ['yes', 'no', 'yes', 'yes', 'yes'], short: 'x' } } as never),
    );

  function readyToTake(id: string): void {
    scoreDecision(root, id, good());
    adjudicate(
      root,
      id,
      { adjudicator: { agent: 'paqad-adjudicator' }, flips: [] },
      { agentId: 'judge' },
    );
  }

  it('takes the best option after the Adjudicator, and records it as AI, not reviewed', () => {
    const id = open('Where should results live today?');
    scoreDecision(root, id, good());
    expect(takeAutoPick(root, id)).toMatchObject({
      taken: false,
      reason: 'The Adjudicator has not checked the stars yet.',
    });
    const outcome = adjudicate(
      root,
      id,
      { adjudicator: { agent: 'paqad-adjudicator', model: 'opus' }, flips: [] },
      { agentId: 'judge' },
    );
    expect(outcome).toMatchObject({ next: 'take-pick', recommendation: 'inline', stars: 5 });
    const taken = takeAutoPick(root, id, { model: 'opus' });
    expect(taken.taken).toBe(true);
    const file = JSON.parse(
      readFileSync(join(root, '.paqad/decisions/resolved', `${id}.json`), 'utf8'),
    ) as Record<string, unknown> & { human_response: { responded_by: string } };
    expect(file.chosen).toBe('inline');
    expect(file.decided_by).toEqual({
      kind: 'ai',
      agent: 'paqad-auto',
      model: 'opus',
      lens_version: '1',
    });
    expect(file.review).toBe('not reviewed');
    expect(file.human_response.responded_by).not.toBe('human');
    expect(answerReusable(root)(file as never)).toBe(false);
  });

  it('refuses when auto is off, or was switched on after the change started', () => {
    const id = open('Where should results live later?');
    readyToTake(id);
    setAuto(false);
    expect(takeAutoPick(root, id)).toMatchObject({ taken: false });
    expect(readPendingContractPacket(root, id)?.status).toBe('pending');
    setAuto(true);
    expect(autoEligibility(root, readPendingContractPacket(root, id)!).eligible).toBe(true);
    const lateRoot = mkdtempSync(join(tmpdir(), 'paqad-auto-late-'));
    try {
      mkdirSync(join(lateRoot, '.paqad/configs'), { recursive: true });
      writeFileSync(join(lateRoot, 'package.json'), '{}');
      recordAutoAtStart(lateRoot, CHANGE);
      writeFileSync(
        join(lateRoot, '.paqad/configs/decisions.yaml'),
        'schema_version: 1\nauto: true\n',
      );
      const late = createPendingDecision(lateRoot, {
        category: 'architecture-path',
        title: 'Where should results live early?',
        context: 'c',
        options: [
          { option_key: 'inline', label: 'A' },
          { option_key: 'ledger', label: 'B' },
        ],
        change: CHANGE,
      }).id;
      expect(takeAutoPick(lateRoot, late)).toMatchObject({
        taken: false,
        reason: 'Auto is off, or it was switched on after this change started.',
      });
    } finally {
      rmSync(lateRoot, { recursive: true, force: true });
    }
  });

  it('leaves a sensitive question to a person', () => {
    const id = open('Lower the bar for this folder?', 'quality.ratchet_exception');
    readyToTake(id);
    expect(readPendingContractPacket(root, id)!.sensitive!.rows).toContain('quality-bar');
    expect(takeAutoPick(root, id)).toMatchObject({ taken: false });
    expect(() =>
      resolvePendingDecision(root, id, 'inline', '', { decidedBy: { kind: 'ai', agent: 'x' } }),
    ).toThrow(/only a person answers it/);
    expect(
      resolvePendingDecision(root, id, 'inline', '', { decidedBy: { kind: 'human' } }).packet
        .chosen,
    ).toBe('inline');
  });

  it('leaves a question whose best option stays below 4 to a person', () => {
    const id = open('Where should results live if all weak?');
    scoreDecision(
      root,
      id,
      scoreFile(option('inline', WEAK as never), option('ledger', WEAK as never)),
    );
    adjudicate(root, id, { adjudicator: { agent: 'j' }, flips: [] }, { agentId: 'judge' });
    const verdict = autoEligibility(root, readPendingContractPacket(root, id)!);
    expect(verdict).toMatchObject({ eligible: false });
    expect(verdict.reason).toMatch(/below the bar of 4/);
    expect(() =>
      resolvePendingDecision(root, id, 'inline', '', { decidedBy: { kind: 'ai', agent: 'x' } }),
    ).toThrow(/below the bar/);
  });

  it('leaves an unrated question to a person', () => {
    const id = open('Where should results live unrated?');
    expect(takeAutoPick(root, id)).toMatchObject({ taken: false });
  });

  it('takes a fixed question with its fixed recommendation, and only with one', () => {
    const id = open('Open a pull request for this change?', 'delivery.open_pr', true);
    const taken = takeAutoPick(root, id);
    expect(taken.taken).toBe(true);
    const file = readFileSync(join(root, '.paqad/decisions/resolved', `${id}.json`), 'utf8');
    expect(file).toContain('Fixed rule, not rated');
    const none = createPendingDecision(root, {
      category: 'delivery.open_pr',
      title: 'Open another pull request?',
      context: 'c',
      options: [
        { option_key: 'yes', label: 'Yes' },
        { option_key: 'no', label: 'No' },
      ],
      change: CHANGE,
      fixed: true,
    }).id;
    expect(takeAutoPick(root, none)).toMatchObject({ taken: false });
  });

  it('leaves a fixed question with a sensitive category to a person', () => {
    const id = open('Ship with CI red?', 'delivery.ci_red', true);
    expect(takeAutoPick(root, id)).toMatchObject({ taken: false });
  });
});

describe('AC-21 the Adjudicator can only lower a yes to a no', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'paqad-adjudicate-'));
    writeFileSync(join(root, 'package.json'), '{\n  "name": "x"\n}\n');
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
    delete process.env.SE_AGENT_ID;
  });

  function rated(title = 'Where should results live?'): string {
    const id = createPendingDecision(root, {
      category: 'architecture-path',
      title,
      context: 'c',
      options: [
        { option_key: 'inline', label: 'In the review file' },
        { option_key: 'ledger', label: 'In the ledger' },
      ],
      scored: true,
    }).id;
    scoreDecision(root, id, scoreFile(option('inline'), option('ledger')));
    return id;
  }

  const file = (flips: unknown[]) => ({ adjudicator: { agent: 'paqad-adjudicator' }, flips });
  const strike = (check: string, lens: number, option_key = 'inline') => ({
    option_key,
    lens,
    check,
    why: 'The cited file does not show it.',
  });

  it('lowers a yes, re-adds the stars and names the new best option', () => {
    const id = rated();
    const outcome = adjudicate(root, id, file([strike('2.1', 2)]), { agentId: 'judge' });
    expect(outcome).toMatchObject({
      flips: 1,
      recommendation: 'ledger',
      stars: 5,
      next: 'take-pick',
    });
    const packet = readPendingContractPacket(root, id)!;
    expect(packet.scores!.inline.stars).toBe(4);
    expect(packet.scores!.inline.lenses.find((l) => l.lens === 2)!.answers[0]).toBe('no');
    expect(packet.adjudication).toMatchObject({ status: 'done', agent: 'paqad-adjudicator' });
    expect(packet.adjudication!.flips).toEqual([
      { option_key: 'inline', lens: 2, check: '2.1', why: 'The cited file does not show it.' },
    ]);
  });

  it('refuses an added yes, a pick, a score and the script check', () => {
    const id = rated();
    expect(() =>
      adjudicate(root, id, file([strike('2.1', 2, 'ledger')]), { agentId: 'judge' }),
    ).not.toThrow();
    expect(() =>
      adjudicate(root, id, file([strike('2.1', 2, 'ledger')]), { agentId: 'judge' }),
    ).toThrow(/not a yes, so there is nothing to lower/);
    expect(() =>
      adjudicate(root, id, { ...file([]), pick: 'inline' }, { agentId: 'judge' }),
    ).toThrow(/never adds a yes, picks an option/);
    expect(() =>
      adjudicate(root, id, file([{ ...strike('2.2', 2), to: 'yes' }]), { agentId: 'judge' }),
    ).toThrow(/is not allowed/);
    expect(() => adjudicate(root, id, file([strike('4.5', 4)]), { agentId: 'judge' })).toThrow(
      /answered by the script/,
    );
    expect(() => adjudicate(root, id, file([strike('3.1', 2)]), { agentId: 'judge' })).toThrow(
      /not a check of lens 2/,
    );
    expect(() =>
      adjudicate(root, id, file([{ ...strike('2.2', 2), why: 'Quicker to build.' }]), {
        agentId: 'judge',
      }),
    ).toThrow(/argues from build effort/);
    expect(() => adjudicate(root, id, { flips: [] }, { agentId: 'judge' })).toThrow(
      /name its adjudicator/,
    );
  });

  it('refuses an Adjudicator that raised or rated the question itself', () => {
    process.env.SE_AGENT_ID = 'raiser-1';
    const id = rated('Raised by an agent?');
    delete process.env.SE_AGENT_ID;
    expect(() => adjudicate(root, id, file([]), { agentId: 'raiser-1' })).toThrow(
      /raised or rated this question itself/,
    );
    expect(adjudicate(root, id, file([]), { agentId: 'someone-else' }).next).toBe('take-pick');
  });

  it('sends the question back to a retry when the best falls below 4, and to a person when none are left', () => {
    const id = rated('Falls below four?');
    const flips = ['2.1', '2.2'].flatMap((check) =>
      ['inline', 'ledger'].map((key) => strike(check, 2, key)),
    );
    const outcome = adjudicate(root, id, file(flips), { agentId: 'judge' });
    expect(outcome).toMatchObject({ stars: 3, next: 'retry' });
    expect(outcome.retry.retriesLeft).toBe(3);

    const spent = createPendingDecision(root, {
      category: 'architecture-path',
      title: 'Falls below four and no retries left?',
      context: 'c',
      options: [
        { option_key: 'inline', label: 'In the review file' },
        { option_key: 'ledger', label: 'In the ledger' },
      ],
      scored: true,
    }).id;
    scoreDecision(
      root,
      spent,
      scoreFile(
        option('inline', {
          5: { answers: ['no', 'no', 'yes', 'yes', 'yes'], short: 'x' },
        } as never),
        option('ledger'),
      ),
    );
    for (let index = 1; index <= 3; index += 1) {
      scoreDecision(
        root,
        spent,
        scoreFile(
          option(
            'inline',
            { 5: { answers: ['no', 'no', 'yes', 'yes', 'yes'], short: 'x' } } as never,
            {
              changed: `try ${index}`,
            },
          ),
          option('ledger'),
        ),
      );
    }
    const last = adjudicate(root, spent, file(['2.1', '2.2'].map((c) => strike(c, 2, 'ledger'))), {
      agentId: 'judge',
    });
    expect(last.next).toBe('person');
  });
});
