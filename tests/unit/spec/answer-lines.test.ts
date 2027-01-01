import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { resolvePauseDecision } from '@/dashboard/approvals.js';
import {
  createPendingDecision,
  readPendingContractPacket,
  resolvePendingDecision,
} from '@/decisions/authoring.js';
import { suggestEarlierAnswer } from '@/decisions/earlier-answers.js';
import { overruleDecision } from '@/decisions/overrule.js';
import { featureChangeKey } from '@/feature-evidence/paths.js';
import { markQuestionNotRated } from '@/decisions/scoring/score-check.js';
import { currentFeature, openFeatureChange } from '@/feature-evidence/stage-ledger.js';
import { recoverAnswers, specLineWriter } from '@/spec/answer-lines.js';
import { choicesBrief, recordChoices } from '@/spec/choice-search.js';
import { readChoiceRecord, writeChoiceRecord } from '@/spec/choice-record.js';
import { buildFeatureSpec } from '@/spec/feature-spec-builder.js';
import { searchBlockers } from '@/spec/search-blockers.js';
import { readSearchFacts } from '@/spec/search-facts.js';
import { stagedFilePath, writeRequest } from '@/spec-pipeline/run-store.js';

import { asFinder, searchSpec } from '../../shared/choice-list.js';

const SES = 'ses_answer_lines';
const REQUEST = 'Keep a list of drafts.';
const HEADING = '## Functional requirements';
const EXPIRE = '- FR-1: A draft is deleted after 30 days.';
const KEEP = '- FR-2: Nothing deletes a  "draft"; it stays (for ever).';
const SPEC = [
  '# Drafts',
  '',
  HEADING,
  '',
  EXPIRE,
  '',
  '## Invariants',
  '',
  '- INV-1: A draft never shows to others.',
  '',
  'No choices: the request settles everything.',
  '',
].join('\n');

const finding = (question = 'How long are drafts kept?') => ({
  spec_words: 'deleted after 30 days',
  question,
  options: [
    { label: 'Delete after 30 days', now: true },
    { label: 'Keep for ever', spec_edits: [{ heading: HEADING, before: EXPIRE, after: KEEP }] },
  ],
});

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return { ...actual, renameSync: vi.fn(actual.renameSync) };
});

describe('an answer writes its spec lines', () => {
  let root: string;
  let dir: string;

  beforeEach(() => {
    vi.stubEnv('SE_SESSION', SES);
    vi.stubEnv('SE_AGENT_ID', '');
    root = mkdtempSync(join(tmpdir(), 'paqad-answer-lines-'));
    mkdirSync(join(root, '.paqad'), { recursive: true });
    openFeatureChange(root, SES, { adapter: 'claude-code', title: 'Drafts', ulidSeed: 5 });
    dir = currentFeature(root, SES)!;
    writeFileSync(join(root, 'spec.md'), SPEC);
    writeRequest(root, dir, REQUEST);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  });

  function search(result: Record<string, unknown>): { questions: string[] } {
    const recorded = searchSpec(root, SES, 'spec.md', result);
    for (const id of recorded.questions) markQuestionNotRated(root, id, 'No agent could start.');
    return recorded;
  }

  const text = (path = 'spec.md') => readFileSync(join(root, path), 'utf8');
  const keyOf = (id: string, label: string) =>
    readPendingContractPacket(root, id)!.options.find((entry) => entry.label === label)!.option_key;
  const isPending = (id: string) => readPendingContractPacket(root, id) !== null;
  const answer = (id: string, label: string, extra = {}) =>
    resolvePendingDecision(root, id, keyOf(id, label), undefined, {
      specLines: specLineWriter(root),
      ...extra,
    });
  const journals = () =>
    readdirSync(join(root, '.paqad/tmp/answer-lines')).filter((name) => name.endsWith('.json'));

  function blockers(): string[] {
    const spec = buildFeatureSpec({ spec_id: 'S', spec_file: 'spec.md', spec_markdown: text() });
    return searchBlockers(
      spec,
      readSearchFacts({
        projectRoot: root,
        dirName: dir,
        spec,
        markdown: text(),
        request: REQUEST,
        signedBy: null,
      }),
    );
  }

  function stagePipelineCopy(): { craft: string; trace: string } {
    const craft = stagedFilePath(dir, 'craft');
    const trace = stagedFilePath(dir, 'trace');
    mkdirSync(join(root, craft, '..'), { recursive: true });
    writeFileSync(join(root, craft), SPEC);
    const entries = [
      { id: 'FR-1', kind: 'FR', source: 'request' },
      { id: 'INV-1', kind: 'INV', source: 'request' },
    ];
    writeFileSync(join(root, trace), JSON.stringify({ entries }));
    return { craft, trace };
  }

  it('AC-52: writes the lines, the choice line, the pipeline copy and the trace entry', () => {
    const { craft, trace } = stagePipelineCopy();
    const [id] = search({ found: [finding()] }).questions;
    answer(id!, 'Keep for ever');
    const wanted = SPEC.replace(EXPIRE, KEEP).replace(
      'No choices: the request settles everything.',
      `- CH-1: How long are drafts kept? Keep for ever. Source: ${id}, `,
    );
    expect(text().startsWith(wanted.trimEnd())).toBe(true);
    expect(text(craft)).toBe(text());
    expect(JSON.parse(text(trace)).entries).toEqual([
      { id: 'INV-1', kind: 'INV', source: 'request' },
      { id: 'FR-2', kind: 'FR', source: id },
    ]);
    expect(blockers()).toEqual([]);
    expect(journals()).toEqual([]);
  });

  it('AC-52: an answer in Approvals writes the same lines', () => {
    const [id] = search({ found: [finding()] }).questions;
    resolvePauseDecision(root, { decisionId: id!, chosenOptionKey: keyOf(id!, 'Keep for ever') });
    expect(text()).toContain(KEEP);
    expect(text()).toContain(`Source: ${id}`);
    expect(blockers()).toEqual([]);
  });

  it('AC-52: keeping what the spec says now adds only the choice line', () => {
    const [id] = search({ found: [finding()] }).questions;
    answer(id!, 'Delete after 30 days');
    expect(text()).toContain(EXPIRE);
    expect(text()).toContain('- CH-1: How long are drafts kept? Delete after 30 days.');
    expect(blockers()).toEqual([]);
  });

  it('AC-54: a line that is not there once saves nothing and leaves the question open', () => {
    const [id] = search({ found: [finding()] }).questions;
    for (const changed of [
      SPEC.replace(EXPIRE, ''),
      SPEC.replace(EXPIRE, `${EXPIRE}\n${EXPIRE}`),
    ]) {
      writeFileSync(join(root, 'spec.md'), changed);
      expect(() => answer(id!, 'Keep for ever')).toThrow(/it has to be there once/);
      expect(text()).toBe(changed);
      expect(isPending(id!)).toBe(true);
    }
    rmSync(join(root, 'spec.md'));
    expect(() => answer(id!, 'Keep for ever')).toThrow(/not where the search read it/);
  });

  it('AC-54: an answer with spec lines never writes to another change', () => {
    const { id } = createPendingDecision(root, {
      category: 'architecture-path',
      title: 'How long are notes kept?',
      context: 'Notes pile up.',
      options: [
        { option_key: 'keep', label: 'Keep', spec_edits: [] },
        {
          option_key: 'drop',
          label: 'Drop',
          spec_edits: [{ heading: HEADING, before: EXPIRE, after: null }],
        },
      ],
      change: 'another-change',
    });
    expect(() => answer(id, 'Drop')).toThrow(/belongs to no open change/);
    expect(() => resolvePendingDecision(root, id, 'drop')).toThrow(/writes spec lines/);
    expect(isPending(id)).toBe(true);
    expect(text()).toBe(SPEC);
  });

  it('AC-53: a save that fails puts the spec back, and answering again works', () => {
    const [id] = search({ found: [finding()] }).questions;
    const before = text();
    const packet = readPendingContractPacket(root, id!)!;
    const change = { packet, chosen: keyOf(id!, 'Keep for ever') };
    expect(() =>
      specLineWriter(root)(change, () => {
        expect(text()).toContain(KEEP);
        throw new Error('The disk is full.');
      }),
    ).toThrow('The disk is full.');
    expect(text()).toBe(before);
    expect(journals()).toEqual([]);
    answer(id!, 'Keep for ever');
    expect(text()).toContain(KEEP);
  });

  it('AC-52: an answer is saved when Windows refuses the first rename of the spec', () => {
    const [id] = search({ found: [finding()] }).questions;
    const spec = join(root, 'spec.md');
    const rename = vi.mocked(renameSync).getMockImplementation()!;
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    let refused = false;
    vi.mocked(renameSync).mockImplementation((from, to) => {
      if (to === spec && !refused) {
        refused = true;
        throw Object.assign(new Error('operation not permitted'), { code: 'EPERM' });
      }
      rename(from, to);
    });
    Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
    try {
      answer(id!, 'Keep for ever');
    } finally {
      Object.defineProperty(process, 'platform', platform);
      vi.mocked(renameSync).mockImplementation(rename);
    }
    expect(refused).toBe(true);
    expect(text()).toContain(KEEP);
    expect(isPending(id!)).toBe(false);
    expect(journals()).toEqual([]);
    expect(readdirSync(root).filter((name) => name.endsWith('.tmp'))).toEqual([]);
  });

  it.each([true, false])('AC-53: a stop in the middle is settled, answer saved: %s', (saved) => {
    const [id] = search({ found: [finding()] }).questions;
    const before = text();
    const pending = join(root, '.paqad/decisions/pending', `${id}.json`);
    const packet = readFileSync(pending, 'utf8');
    answer(id!, 'Keep for ever');
    const after = text();
    writeFileSync(pending, packet);
    if (!saved) rmSync(join(root, '.paqad/decisions/resolved', `${id}.json`));
    writeFileSync(join(root, 'spec.md'), saved ? before : after);
    writeFileSync(
      join(root, '.paqad/tmp/answer-lines', `${id}.json`),
      JSON.stringify({ decision_id: id, files: [{ path: 'spec.md', before, after }] }),
    );
    recoverAnswers(root);
    expect(text()).toBe(saved ? after : before);
    expect(existsSync(pending)).toBe(!saved);
    expect(journals()).toEqual([]);
  });

  it('INV-1: an answered line that is put back as it was is searched again', () => {
    const [id] = search({ found: [finding()] }).questions;
    answer(id!, 'Keep for ever');
    expect(blockers()).toEqual([]);
    writeFileSync(join(root, 'spec.md'), text().replace(KEEP, EXPIRE));
    const [line] = blockers();
    expect(line).toContain('The spec changed after the search');
    expect(line).toContain(EXPIRE);
    const brief = asFinder(root, SES, () => choicesBrief(root, dir, 'spec.md'), 'finder-2');
    expect(brief.judge_decisions).toMatchObject([{ decision_id: id, chosen: 'Keep for ever' }]);
    expect(brief.spec_lines.map((entry) => entry.text)).toContain(EXPIRE);
    asFinder(
      root,
      SES,
      () =>
        recordChoices(root, dir, {
          decisions: [{ decision_id: id, verdict: 'differs', spec_words: 'after 30 days' }],
        }),
      'finder-2',
    );
    expect(blockers()).toEqual([expect.stringContaining('Make the spec say what the chosen')]);
  });

  it('INV-1: an answer whose choice line was taken out is searched again', () => {
    const [id] = search({ found: [finding()] }).questions;
    answer(id!, 'Keep for ever');
    const without = text()
      .split('\n')
      .filter((line) => !line.includes(`Source: ${id}`));
    writeFileSync(join(root, 'spec.md'), [...without, 'No choices: none.', ''].join('\n'));
    expect(blockers()[0]).toContain('How long are drafts kept?');
  });

  it('AC-57: a new heading that states behaviour is searched after an answer', () => {
    const [id] = search({ found: [finding()] }).questions;
    answer(id!, 'Keep for ever');
    writeFileSync(join(root, 'spec.md'), `${text()}\n## Drafts are deleted after 30 days\n`);
    expect(blockers()[0]).toContain('## Drafts are deleted after 30 days');
  });

  it('AC-57: the finder gets the text around a removed line', () => {
    search({});
    writeFileSync(join(root, 'spec.md'), text().replace(EXPIRE, ''));
    const brief = asFinder(root, SES, () => choicesBrief(root, dir, 'spec.md'), 'finder-2');
    expect(brief.spec_lines.map((entry) => entry.text)).toContain(HEADING);
  });

  it('AC-59: an overrule that brings the line back asks the closed second finding', () => {
    const second = finding('Who may delete a draft?');
    const [id] = search({ found: [finding(), second] }).questions;
    const keep = keyOf(id!, 'Delete after 30 days');
    answer(id!, 'Keep for ever', { decidedBy: { kind: 'ai', agent: 'paqad-auto' } });
    expect(readChoiceRecord(root, dir)!.found[1]!.settled).toBe(true);
    overruleDecision(root, id!, keep, 'Too much space', SES, specLineWriter(root));
    const again = readChoiceRecord(root, dir)!.found[1]!;
    expect(again.settled).toBeUndefined();
    expect(readPendingContractPacket(root, again.decision_id!)!.title).toBe(
      'Who may delete a draft?',
    );
    expect(blockers()).toEqual([expect.stringContaining(`Answer ${again.decision_id} first`)]);
  });

  it('AC-56: an overrule before the freeze takes the old lines out and writes the new ones', () => {
    const [id] = search({ found: [finding()] }).questions;
    const keep = keyOf(id!, 'Delete after 30 days');
    answer(id!, 'Keep for ever', { decidedBy: { kind: 'ai', agent: 'paqad-auto' } });
    const next = overruleDecision(root, id!, keep, 'Too much space', SES, specLineWriter(root));
    expect(text()).toContain(EXPIRE);
    expect(text()).not.toContain(KEEP);
    expect(text()).toContain(`Delete after 30 days. Source: ${next.id}, ${keep}.`);
    expect(text()).not.toContain(id!);
    expect(blockers()).toEqual([]);
  });

  it('AC-56: an overrule after the freeze asks the spec change question', () => {
    const [id] = search({ found: [finding()] }).questions;
    const keep = keyOf(id!, 'Delete after 30 days');
    answer(id!, 'Keep for ever', { decidedBy: { kind: 'ai', agent: 'paqad-auto' } });
    const frozen = text();
    writeFileSync(
      join(root, '.paqad/ledger/feature-evidence', dir, 'specification.json'),
      JSON.stringify({ frozen: true, spec_id: 'S', spec_file: 'spec.md' }),
    );
    overruleDecision(root, id!, keep, 'Too much space', SES, specLineWriter(root));
    expect(text()).toBe(frozen);
    const open = readdirSync(join(root, '.paqad/decisions/pending')).map((name) =>
      text(`.paqad/decisions/pending/${name}`),
    );
    expect(open.join()).toContain('spec.change');
    expect(open.join()).toContain(featureChangeKey(dir));
  });

  it('AC-59: the second finding on one line waits, then is asked', () => {
    const second = finding('Who may delete a draft?');
    const { questions } = search({ found: [finding(), second] });
    expect(questions).toHaveLength(1);
    expect(readChoiceRecord(root, dir)!.found[1]).toMatchObject({
      waits_for: questions[0],
      decision_id: null,
    });
    answer(questions[0]!, 'Delete after 30 days');
    const waited = readChoiceRecord(root, dir)!.found[1]!;
    expect(waited.waits_for).toBeNull();
    expect(readPendingContractPacket(root, waited.decision_id!)!.title).toBe(
      'Who may delete a draft?',
    );
  });

  const record = () => readChoiceRecord(root, dir)!;
  const journal = (body: object) =>
    writeFileSync(join(root, '.paqad/tmp/answer-lines/D-1.json'), JSON.stringify(body));

  it.each([
    ['is asked', 'Delete after 30 days'],
    ['is closed', 'Keep for ever'],
  ])('AC-53, AC-59: after a stop before the last write the second finding %s', (end, label) => {
    const second = finding('Who may delete a draft?');
    const [id] = search({ found: [finding(), second] }).questions;
    const waiting = record();
    answer(id!, label);
    const opened = record().found[1]!.decision_id;
    writeChoiceRecord(root, dir, waiting);
    expect(blockers()).toContainEqual(expect.stringContaining(`It waited for ${id}`));

    recoverAnswers(root);
    recoverAnswers(root);
    const after = record().found[1]!;
    expect(after).toMatchObject({ waits_for: null, decision_id: opened });
    if (end === 'is closed') {
      expect(after.settled).toBe(true);
      expect(blockers()).toEqual([]);
      return;
    }
    expect(readdirSync(join(root, '.paqad/decisions/pending'))).toEqual([`${opened}.json`]);
    expect(blockers()).toEqual([expect.stringContaining(`Answer ${opened} first`)]);
    suggestEarlierAnswer(root, opened!, { none: true, reason: 'another matter' });
    markQuestionNotRated(root, opened!, 'No agent could start.');
    answer(opened!, 'Delete after 30 days');
    expect(blockers()).toEqual([]);
  });

  it('AC-53, AC-59: a stop after an overrule still asks the closed second finding', () => {
    const second = finding('Who may delete a draft?');
    const [id] = search({ found: [finding(), second] }).questions;
    const keep = keyOf(id!, 'Delete after 30 days');
    answer(id!, 'Keep for ever', { decidedBy: { kind: 'ai', agent: 'paqad-auto' } });
    const closed = record();
    const next = overruleDecision(root, id!, keep, 'Too much space', SES, specLineWriter(root));
    const opened = record().found[1]!.decision_id;
    writeChoiceRecord(root, dir, closed);
    journal({ decision_id: next.id, files: [], dir_name: dir, reopens: true });
    recoverAnswers(root);
    expect(record().found[1]).toMatchObject({ decision_id: opened, waits_for: null });
    expect(journals()).toEqual([]);
  });

  it('AC-59: a stop while questions are opened does not ask one of them twice', () => {
    const [id] = search({ found: [finding()] }).questions;
    rmSync(join(root, '.paqad/ledger/feature-evidence', dir, 'choices.json'));
    expect(search({ found: [finding()] }).questions).toEqual([id]);
  });

  it('AC-59: the second finding is closed when the first answer changed the line', () => {
    const second = finding('Who may delete a draft?');
    const { questions } = search({ found: [finding(), second] });
    answer(questions[0]!, 'Keep for ever');
    expect(readChoiceRecord(root, dir)!.found[1]).toMatchObject({
      waits_for: null,
      decision_id: null,
      settled: true,
    });
    expect(blockers()).toEqual([]);
    expect(() => asFinder(root, SES, () => choicesBrief(root, dir, 'spec.md'))).toThrow(
      /Nothing in the spec changed/,
    );
  });

  it.each(['{}', '[]', 'null', '{"found": 1}', '{"fou'])(
    'AC-53, AC-59: a damaged choices.json of another change counts as missing: %s',
    (damaged) => {
      const other = 'another-change-01MB8AM73JP9BFXGCTS4BVXRKC';
      const folder = join(root, '.paqad/ledger/feature-evidence', other);
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, 'choices.json'), damaged);
      expect(readChoiceRecord(root, other)).toBeNull();
      const [id] = search({ found: [finding()] }).questions;
      recoverAnswers(root);
      answer(id!, 'Keep for ever');
      expect(blockers()).toEqual([]);
    },
  );

  it.each(['{"decision_id": "D-', 'null', '{}'])(
    'AC-53: an unreadable journal is named with what to do: %s',
    (damaged) => {
      const [id] = search({ found: [finding()] }).questions;
      const path = '.paqad/tmp/answer-lines/D-1.json';
      mkdirSync(join(root, path, '..'), { recursive: true });
      writeFileSync(join(root, path), damaged);
      expect(() => recoverAnswers(root)).toThrow(
        `${path} cannot be read. It holds the spec lines of an answer that was stopped halfway. Delete this file`,
      );
      rmSync(join(root, path));
      answer(id!, 'Keep for ever');
      expect(blockers()).toEqual([]);
    },
  );

  it('AC-59: a waiting finding of a frozen spec is not asked', () => {
    const second = finding('Who may delete a draft?');
    const [id] = search({ found: [finding(), second] }).questions;
    const waiting = record();
    answer(id!, 'Delete after 30 days');
    rmSync(join(root, '.paqad/decisions/pending', `${record().found[1]!.decision_id}.json`));
    writeChoiceRecord(root, dir, waiting);
    writeFileSync(
      join(root, '.paqad/ledger/feature-evidence', dir, 'specification.json'),
      JSON.stringify({ frozen: true }),
    );
    recoverAnswers(root);
    expect(readdirSync(join(root, '.paqad/decisions/pending'))).toEqual([]);
    expect(record().found[1]!.waits_for).toBe(id);
  });
});
