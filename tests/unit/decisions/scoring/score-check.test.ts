import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PATHS } from '@/core/constants/paths.js';
import {
  answerPendingDecision,
  createPendingDecision,
  readPendingContractPacket,
  resolvePendingDecision,
} from '@/decisions/authoring.js';
import { buildQuestionBlock } from '@/decisions/earlier-answers.js';
import { readAnyDecisionPacket } from '@/decisions/packet-shape.js';
import {
  MAX_REFUSED_ATTEMPTS,
  markQuestionNotRated,
  recommendedByLabel,
  recommendedSuffix,
  scoreDecision,
  smallTag,
} from '@/decisions/scoring/score-check.js';
import { ScoringRefusal } from '@/decisions/scoring/score.js';
import { createDecisionCommand } from '@/cli/commands/decision.js';

import { improveDecision } from '@/decisions/scoring/improve.js';

import { FILE_EVIDENCE, allLenses, improveThenRate, option, scoreFile } from './fixtures.js';

const OPTIONS = [
  { option_key: 'inline', label: 'In the review file' },
  { option_key: 'ledger', label: 'In the ledger' },
];
const WEAK = { 5: { answers: ['no', 'no', 'yes', 'yes', 'yes'] as const } };

describe('score_check on a packet', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'paqad-score-check-'));
    writeFileSync(join(root, 'package.json'), '{\n  "name": "x"\n}\n');
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  function open(category = 'architecture-path', title = 'Where should review results live?') {
    return createPendingDecision(root, {
      category,
      title,
      context: 'Pick where review results are kept.',
      options: OPTIONS,
      recommendation: 'ledger',
      scored: true,
      agentWorded: true,
    }).id;
  }

  function rate(id: string, file: unknown, name = 'paqad') {
    return scoreDecision(root, id, file, { displayName: name });
  }

  const fullFile = () =>
    scoreFile(
      option('inline', {}, { leaves_behind: { added: { files: 1 } } }),
      option('ledger', {}, { leaves_behind: { added: { files: 3, settings: 1 } } }),
    );

  it('AC-1 demands the step on a scored question and ignores the agent recommendation', () => {
    const id = open();
    const packet = readPendingContractPacket(root, id)!;
    expect(packet.score_check).toEqual({ status: 'required', lens_version: '1' });
    expect(packet.recommendation).toBeNull();
  });

  it('never demands the step on a fixed question or when the opener did not ask for scoring', () => {
    const fixed = open('fix.proof_method', 'How should this fix be proven?');
    expect(readPendingContractPacket(root, fixed)!.score_check).toBeUndefined();
    const authoring = open('authoring.overlap', 'Should this skill overlap?');
    expect(readPendingContractPacket(root, authoring)!.score_check).toBeUndefined();
    const plain = createPendingDecision(root, {
      category: 'architecture-path',
      title: 'Plain question here',
      context: 'c',
      options: OPTIONS,
    }).id;
    expect(readPendingContractPacket(root, plain)!.score_check).toBeUndefined();
    expect(() => scoreDecision(root, fixed, fullFile())).toThrow(/fixed questions/);
  });

  it('AC-6 AC-14 writes stars, ordering, the recommendation and all 12 lens results per option', () => {
    const id = open();
    const outcome = rate(id, fullFile());
    expect(outcome.rated).toBe(true);
    expect(outcome.recommendation).toBe('inline');
    const packet = readPendingContractPacket(root, id)!;
    expect(packet.options.map((entry) => entry.option_key)).toEqual(['inline', 'ledger']);
    expect(Object.keys(packet.scores!)).toEqual(['inline', 'ledger']);
    for (const score of Object.values(packet.scores!)) expect(score.lenses).toHaveLength(12);
    expect(packet.scores!.inline.stars).toBe(5);
    expect(packet.scores!.ledger.stars).toBe(4);
    expect(packet.scores!.ledger.lenses.find((l) => l.lens === 4)!.answers[4]).toBe('no');
    expect(packet.leaves_behind!.ledger.net).toBe(4);
    expect(packet.retries!.count).toBe(0);
    expect(packet.score_check).toEqual({ status: 'done', lens_version: '1' });
    expect(packet.undo_class).toMatchObject({
      class: 'costly',
      rule: 'default for architecture-path',
    });
    expect(packet.options[1].trade_off).toContain('Cost for the business');
    expect(
      readAnyDecisionPacket(
        JSON.parse(readFileSync(join(root, PATHS.DECISIONS_PENDING_DIR, `${id}.json`), 'utf8')),
      ),
    ).not.toBeNull();
  });

  it('AC-3 recommends the option that leaves less behind when stars tie', () => {
    const id = open();
    rate(
      id,
      scoreFile(
        option('inline', {}, { leaves_behind: { added: { files: 5 } } }),
        option('ledger', {}, { leaves_behind: { added: { files: 1 } } }),
      ),
    );
    expect(readPendingContractPacket(root, id)!.recommendation).toBe('ledger');
  });

  it('writes Recommended by the display name only on a first ranked option with 4 stars', () => {
    const id = open();
    rate(id, fullFile(), 'Acme');
    const packet = readPendingContractPacket(root, id)!;
    expect(packet.recommendation_text).toMatch(/^Recommended by Acme: /);
    const stored = JSON.parse(
      readFileSync(join(root, PATHS.DECISIONS_PENDING_DIR, `${id}.json`), 'utf8'),
    ) as { recommendation_reason: string };
    expect(stored.recommendation_reason).toMatch(/^Recommended by Acme/);

    const below = open('architecture-path', 'A different question for stars below four?');
    rate(below, scoreFile(option('inline', WEAK), option('ledger', WEAK)));
    const text = readPendingContractPacket(root, below)!.recommendation_text!;
    expect(text).toMatch(/^Best of these at 3 of 5 stars after 0 retries/);
    expect(text).not.toMatch(/Recommended by/);
  });

  it('builds the label, the suffix and the small tag from the display name', () => {
    expect(recommendedByLabel('paqad')).toBe('Recommended by paqad');
    expect(recommendedSuffix('Acme')).toBe('(Recommended by Acme)');
    expect(smallTag('paqad')).toBe('paqad');
    expect(smallTag('Twelve chars')).toBe('Twelve chars');
    expect(smallTag('Thirteen char')).toBeNull();
  });

  it('AC-2 refuses a score, a recommendation or Recommended by written by an agent', () => {
    const id = open();
    const withKey = (key: string, value: unknown) => ({ ...fullFile(), [key]: value });
    expect(() => rate(id, withKey('recommendation', 'inline'))).toThrow(/only the script writes/);
    expect(() => rate(id, withKey('stars', 5))).toThrow(/only the script writes/);
    const nested = fullFile();
    (nested.options[0] as unknown as Record<string, unknown>).score = 5;
    expect(() => rate(id, nested)).toThrow(/options\[0\]\.score/);
    const lensScore = fullFile();
    (lensScore.options[1].lenses[0] as unknown as Record<string, unknown>).score = 5;
    expect(() => rate(id, lensScore)).toThrow(/only the script writes/);
    const text = fullFile();
    text.options[0].lenses[1].reason = 'This is Recommended by paqad for sure.';
    expect(() => rate(id, text)).toThrow(/Only the script writes that line/);
    const named = fullFile();
    named.options[0].lenses[1].reason = 'recommended  by Acme.';
    expect(() => rate(id, named, 'Acme')).toThrow(/Only the script writes that line/);
  });

  it('refuses missing evidence, effort language, a missing lens and a wrong option', () => {
    const id = open();
    const noFile = fullFile();
    noFile.options[0].lenses[2].evidence = [{ kind: 'file', path: 'src/none.ts', line: 1 }];
    expect(() => rate(id, noFile)).toThrow(
      /options\[0\]\.lenses\[2\]\.evidence\[0\]: src\/none\.ts does not exist/,
    );
    const effort = fullFile();
    effort.options[1].lenses[3].reason = 'Quicker to build than the rest.';
    expect(() => rate(id, effort)).toThrow(/argues from build effort/);
    const missing = fullFile();
    missing.options[0].lenses.pop();
    expect(() => rate(id, missing)).toThrow(/Lens 12 has no rating/);
    expect(() => rate(id, scoreFile(option('inline'), option('ghost')))).toThrow(
      /not one of the question's options/,
    );
    expect(() => rate(id, scoreFile(option('inline')))).toThrow(/2 to 5 options/);
  });

  it('strips markup out of the reason before it is stored', () => {
    const id = open();
    const file = fullFile();
    file.options[0].lenses[0].reason = '<b>It</b> does **the job**.';
    rate(id, file);
    const lens = readPendingContractPacket(root, id)!.scores!.inline.lenses[0];
    expect(lens.reason).toBe('It does the job.');
  });

  it('AC-24 refuses to resolve a scored question before it has its stars, then allows it', () => {
    const id = open();
    expect(() => resolvePendingDecision(root, id, 'inline')).toThrow(
      /must be rated before it is answered/,
    );
    rate(id, fullFile());
    const resolved = resolvePendingDecision(root, id, 'inline', 'ok');
    expect(resolved.packet.chosen).toBe('inline');
    const stored = JSON.parse(readFileSync(resolved.path, 'utf8')) as {
      scores: object;
      decided_by: object;
    };
    expect(stored.scores).toBeDefined();
    expect(stored.decided_by).toEqual({ kind: 'human' });
  });

  it('never scores a question a standing answer settles', () => {
    const first = createPendingDecision(root, {
      category: 'workflow-or-tool',
      title: 'Which formatter should run first?',
      context: 'c',
      options: OPTIONS,
    }).id;
    answerPendingDecision(root, first, 'inline', 'always this', { always: true });
    const again = createPendingDecision(root, {
      category: 'workflow-or-tool',
      title: 'Which formatter should run first?',
      context: 'c',
      options: OPTIONS,
      scored: true,
    });
    expect(again.reused).toBeDefined();
    expect(() => scoreDecision(root, again.id, fullFile())).toThrow(/not found/);
  });

  it('AC-7 keeps a retry going while an option is below 4 and AC-9 holds an unearned rise', () => {
    const id = open();
    const out = rate(id, scoreFile(option('inline', WEAK), option('ledger')));
    expect(out.retry).toMatchObject({ needsRetry: true, retriesUsed: 0, belowBar: ['inline'] });
    const improved = scoreFile(option('inline'), option('ledger'));
    expect(() => rate(id, improved)).toThrow(/cannot be rated now/);
    expect(readPendingContractPacket(root, id)!.score_check?.refusals).toBeUndefined();
    const next = improveThenRate(root, id, improved, 'drops-call');
    expect(next.retry).toMatchObject({ needsRetry: false, retriesUsed: 1 });
    expect(readPendingContractPacket(root, id)!.retries!.rounds).toHaveLength(2);
  });

  it('AC-9 keeps the old lens score of an option whose text did not change, and says so', () => {
    const id = open();
    rate(id, scoreFile(option('inline', WEAK), option('ledger')));
    improveDecision(
      root,
      id,
      {
        options: [
          {
            option_key: 'inline',
            label: 'In the review file',
            changed: 'Rewrote the whole thing.',
          },
        ],
        replaced: [],
      },
      { agentId: 'improver-1' },
    );
    process.env.SE_AGENT_ID = 'rater-1';
    try {
      const out = rate(id, scoreFile(option('inline'), option('ledger')));
      expect(out.retry?.retriesUsed).toBe(1);
    } finally {
      delete process.env.SE_AGENT_ID;
    }
    const packet = readPendingContractPacket(root, id)!;
    expect(packet.scores!.inline.stars).toBe(3);
    expect(packet.retries!.rounds[1].held).toEqual([{ option_key: 'inline', lens: 5 }]);
    expect(packet.retries!.rounds[1].changed).toEqual({});
    expect(packet.score_check?.refusals).toBeUndefined();
  });

  it('AC-8 stops after three retries and keeps the top option with its retry count', () => {
    const id = open();
    rate(id, scoreFile(option('inline', WEAK), option('ledger')));
    for (let index = 1; index <= 3; index += 1) {
      improveThenRate(
        root,
        id,
        scoreFile(option('inline', WEAK), option('ledger')),
        `try ${index}`,
      );
    }
    const packet = readPendingContractPacket(root, id)!;
    expect(packet.retries!.count).toBe(3);
    expect(() =>
      improveThenRate(root, id, scoreFile(option('inline', WEAK), option('ledger')), 'again'),
    ).toThrow(/fourth improvement is refused/);
  });

  it('replaces an option in a retry and keeps the old one with its scores and why', () => {
    const id = open();
    rate(id, scoreFile(option('inline', WEAK), option('ledger')));
    improveDecision(
      root,
      id,
      {
        options: [{ option_key: 'merged', label: 'One file, in both places' }],
        replaced: [{ option_key: 'inline', why: 'It kept a second source of truth.' }],
      },
      { agentId: 'improver-1' },
    );
    process.env.SE_AGENT_ID = 'rater-1';
    try {
      rate(id, scoreFile(option('ledger'), option('merged')));
    } finally {
      delete process.env.SE_AGENT_ID;
    }
    const packet = readPendingContractPacket(root, id)!;
    expect(packet.options.map((entry) => entry.option_key).sort()).toEqual(['ledger', 'merged']);
    expect(packet.options.find((entry) => entry.option_key === 'merged')!.label).toBe(
      'One file, in both places',
    );
    expect(packet.retries!.replaced[0]).toMatchObject({
      option_key: 'inline',
      label: 'In the review file',
      round: 1,
      why: 'It kept a second source of truth.',
    });
  });

  it('marks the question sensitive from its category, and a flag can only be raised', () => {
    const id = open('quality.ratchet_exception', 'Lower the coverage bar for this folder?');
    const file = fullFile();
    file.sensitive_flags = ['Chief: touches a payment path'];
    rate(id, file);
    const packet = readPendingContractPacket(root, id)!;
    expect(packet.sensitive).toEqual({
      sensitive: true,
      rows: ['quality-bar', 'flagged'],
      flags: ['Chief: touches a payment path'],
    });
    const second = open('architecture-path', 'A plain design question that is ordinary?');
    const plain = fullFile();
    plain.touches = ['src/billing/charge.ts'];
    plain.plan_flags = ['schema-change'];
    rate(second, plain);
    expect(readPendingContractPacket(root, second)!.sensitive!.rows).toEqual([
      'sensitive-code',
      'cannot-undo',
    ]);
  });

  it('AC-13 asks the question as not rated after repeated refusals or an unexpected error', () => {
    const id = open();
    const bad = fullFile();
    bad.options[0].lenses[0].reason = 'Less work overall.';
    for (let attempt = 1; attempt < MAX_REFUSED_ATTEMPTS; attempt += 1) {
      expect(() => rate(id, bad)).toThrow(ScoringRefusal);
      expect(readPendingContractPacket(root, id)!.score_check!.status).toBe('required');
    }
    expect(() => rate(id, bad)).toThrow(/asked as not rated/);
    const packet = readPendingContractPacket(root, id)!;
    expect(packet.score_check).toMatchObject({
      status: 'done',
      not_rated: 'the rating was refused 3 times',
    });
    const block = buildQuestionBlock(id, packet as never);
    expect(block.not_rated).toBe('Not rated: the rating was refused 3 times');
    expect(resolvePendingDecision(root, id, 'inline').packet.chosen).toBe('inline');
  });

  it('AC-13 never blocks on an unexpected scoring error', () => {
    const id = open();
    const outcome = rate(id, { options: [null, null] });
    expect(outcome.rated).toBe(false);
    expect(readPendingContractPacket(root, id)!.score_check!.not_rated).toBe('scoring failed');
    expect(resolvePendingDecision(root, id, 'inline').packet.chosen).toBe('inline');
  });

  it('lets a person or agent mark a question not rated with a reason', () => {
    const id = open();
    expect(markQuestionNotRated(root, id, '  <i>No time</i> to rate ')).toMatchObject({
      rated: false,
      not_rated: 'No time to rate',
    });
    expect(() =>
      markQuestionNotRated(root, open('fix.proof_method', 'Proof for this fix?'), 'x'),
    ).toThrow(/fixed questions/);
  });

  it('AC-15 adds the old and new optional fields beside each other so old packets still open', () => {
    const id = open();
    rate(id, fullFile());
    const raw = JSON.parse(
      readFileSync(join(root, PATHS.DECISIONS_PENDING_DIR, `${id}.json`), 'utf8'),
    ) as Record<string, unknown>;
    for (const key of [
      'scores',
      'retries',
      'leaves_behind',
      'undo_class',
      'assumptions',
      'sensitive',
    ]) {
      expect(raw[key]).toBeDefined();
    }
    const old = { ...raw };
    for (const key of [
      'scores',
      'retries',
      'leaves_behind',
      'undo_class',
      'assumptions',
      'sensitive',
      'score_check',
      'recommendation_text',
    ])
      delete old[key];
    expect(readAnyDecisionPacket(old)).not.toBeNull();
  });

  it('runs from the command line with a file, and with --not-rated', async () => {
    const id = open();
    const file = join(root, 'rating.json');
    writeFileSync(file, JSON.stringify(fullFile()));
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createDecisionCommand().parseAsync(['score', id, file, '--project-root', root], {
      from: 'user',
    });
    const printed = JSON.parse(String(log.mock.calls[0][0])) as {
      rated: boolean;
      recommendation: string;
    };
    expect(printed).toMatchObject({ rated: true, recommendation: 'inline' });

    const other = open('architecture-path', 'Another question about review files?');
    await createDecisionCommand().parseAsync(
      ['score', other, '--not-rated', 'no evidence yet', '--project-root', root],
      { from: 'user' },
    );
    expect(readPendingContractPacket(root, other)!.score_check!.not_rated).toBe('no evidence yet');

    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    await createDecisionCommand().parseAsync(['score', other, '--project-root', root], {
      from: 'user',
    });
    expect(String(error.mock.calls[0][0])).toMatch(/Give the score file/);
    process.exitCode = 0;
    mkdirSync(join(root, 'unused'), { recursive: true });
    expect(FILE_EVIDENCE.kind).toBe('file');
    expect(allLenses()).toHaveLength(12);
  });
});
