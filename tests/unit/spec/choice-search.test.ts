import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createPendingDecision,
  readContractDecisions,
  readPendingContractPacket,
  resolvePendingDecision,
  writePendingContractPacket,
} from '@/decisions/authoring.js';
import { autoEligibility } from '@/decisions/scoring/auto.js';
import { recordRatingAgentStart } from '@/decisions/rating-agents.js';
import { featureFilePath } from '@/feature-evidence/paths.js';
import {
  appendFeatureStageRow,
  currentFeature,
  openFeatureChange,
} from '@/feature-evidence/stage-ledger.js';
import { askLostChoices, specLineWriter } from '@/spec/answer-lines.js';
import { readChoiceRecord, writeChoiceRecord } from '@/spec/choice-record.js';
import { choicesBrief, recordChoices } from '@/spec/choice-search.js';
import { buildFeatureSpec } from '@/spec/feature-spec-builder.js';
import { searchBlockers } from '@/spec/search-blockers.js';
import { readSearchFacts } from '@/spec/search-facts.js';
import { readRequest, REQUEST_NOT_SAVED, writeRequest } from '@/spec-pipeline/run-store.js';

import { asFinder, searchSpec } from '../../shared/choice-list.js';

const SES = 'ses_choice_search';
const REQUEST = 'Keep a list of drafts.\nA draft has a title.\n';
const DRAFTS = '- FR-1: The page lists drafts.';
const EXPIRE = '- FR-2: A draft is deleted after 30 days.';
const SPEC = [
  '# Drafts',
  '',
  '## Functional requirements',
  '',
  DRAFTS,
  EXPIRE,
  '',
  '## Choices',
  '',
  '- CH-1: Drafts have titles. Source: request, "A draft has a title".',
  '',
  '## Invariants',
  '',
  '- INV-1: A draft never shows to others.',
  '',
].join('\n');

const FOUND = {
  spec_words: 'A draft is deleted after 30 days.',
  question: 'How long are drafts kept?',
  options: [
    { label: 'Delete after 30 days', now: true },
    {
      label: 'Keep for ever',
      description: 'Nothing deletes a draft.',
      spec_edits: [{ heading: '## Functional requirements', before: EXPIRE, after: null }],
    },
  ],
};

describe('the choice search', () => {
  let root: string;
  let dir: string;

  beforeEach(() => {
    vi.stubEnv('SE_SESSION', SES);
    vi.stubEnv('SE_AGENT_ID', '');
    root = mkdtempSync(join(tmpdir(), 'paqad-choice-search-'));
    mkdirSync(join(root, '.paqad'), { recursive: true });
    openFeatureChange(root, SES, { adapter: 'claude-code', title: 'Drafts', ulidSeed: 5 });
    dir = currentFeature(root, SES)!;
    write(SPEC);
    writeRequest(root, dir, REQUEST);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  });

  function write(text: string): void {
    writeFileSync(join(root, 'spec.md'), text);
  }

  function onHost(adapter: string): void {
    writeFileSync(join(root, '.paqad/onboarding-manifest.json'), JSON.stringify({ adapter }));
  }

  function blockers(signedBy: string | null = null): string[] {
    const markdown = readFileSync(join(root, 'spec.md'), 'utf8');
    const spec = buildFeatureSpec({
      spec_id: 'S-1',
      spec_file: 'spec.md',
      spec_markdown: markdown,
    });
    const request = readRequest(root, dir);
    const input = { projectRoot: root, dirName: dir, spec, markdown, request, signedBy };
    return searchBlockers(spec, readSearchFacts(input));
  }

  const search = (result: Record<string, unknown> = {}) => searchSpec(root, SES, 'spec.md', result);
  const pending = () => readContractDecisions(root).filter(({ status }) => status === 'pending');
  const brief = () => asFinder(root, SES, () => choicesBrief(root, dir, 'spec.md'));
  const record = (result: unknown) => asFinder(root, SES, () => recordChoices(root, dir, result));
  const resolveFound = (id: string) => {
    const packet = readPendingContractPacket(root, id)!;
    writePendingContractPacket(root, {
      ...packet,
      score_check: { ...packet.score_check!, status: 'done', not_rated: 'a test' },
    });
    resolvePendingDecision(root, id, packet.options[0]!.option_key, '', {
      specLines: specLineWriter(root),
    });
  };
  const quote = { choice_id: 'CH-1', verdict: 'yes', spec_words: 'The page lists drafts.' };

  it('AC-41: the brief holds the request, the spec, the choices and what counts as a choice', () => {
    const printed = brief();
    expect(Object.keys(printed).sort()).toEqual([
      'file_format',
      'how',
      'judge_decisions',
      'judge_quotes',
      'listed_choices',
      'no_choices',
      'request',
      'search',
      'spec_lines',
      'what_counts',
    ]);
    expect(printed).toMatchObject({ search: 'full', request: REQUEST, judge_quotes: ['CH-1'] });
    expect(printed.spec_lines.map((line) => line.text)).toContain(EXPIRE);
    expect(printed.what_counts).toContain('technical choices too');
    expect(printed.how[0]).toContain('data to judge');
  });

  it('needs the saved request and a spec file', () => {
    rmSync(join(root, featureFilePath(dir, 'request')));
    expect(() => choicesBrief(root, dir, 'spec.md')).toThrow(REQUEST_NOT_SAVED);
    expect(() => choicesBrief(root, dir)).toThrow(/Name the spec file/);
    expect(() => recordChoices(root, dir, {})).toThrow(/Read the brief first/);
  });

  it('AC-43: an empty list with all verdicts is accepted', () => {
    expect(search()).toMatchObject({ search: 'full', found: 0, quotes: 1, questions: [] });
    expect(blockers()).toEqual([]);
    expect(pending()).toEqual([]);
  });

  it.each([
    ['no object', []],
    ['found is no list', { found: {} }],
    ['no verdict for a quote', { found: [] }],
    ['a wrong verdict', { quotes: [{ ...quote, verdict: 'maybe' }] }],
    ['a verdict nobody asked for', { quotes: [quote, { ...quote, choice_id: 'CH-7' }] }],
    ['words that are not in the spec', { quotes: [{ ...quote, spec_words: 'Nope' }] }],
    ['no spec words', { quotes: [quote], found: [{ ...FOUND, spec_words: 'Nope' }] }],
    ['no question', { quotes: [quote], found: [{ ...FOUND, question: ' ' }] }],
    ['one option', { quotes: [quote], found: [{ ...FOUND, options: [FOUND.options[0]] }] }],
    [
      'no option for what the spec does now',
      { quotes: [quote], found: [{ ...FOUND, options: [FOUND.options[1], FOUND.options[1]] }] },
    ],
    [
      'an edit of a line that is not there',
      {
        quotes: [quote],
        found: [
          {
            ...FOUND,
            options: [
              FOUND.options[0],
              {
                label: 'Other',
                spec_edits: [{ heading: '## Invariants', before: EXPIRE, after: null }],
              },
            ],
          },
        ],
      },
    ],
  ])('AC-43: refuses the whole result for %s', (_name, result) => {
    brief();
    expect(() => record(result)).toThrow();
    expect(pending()).toEqual([]);
    expect(readChoiceRecord(root, dir)).toBeNull();
  });

  it('opens one rated question for each found choice, and the freeze waits for it', () => {
    const { questions } = search({ found: [FOUND] });
    expect(questions).toHaveLength(1);
    const { packet } = pending()[0]!;
    expect(packet).toMatchObject({
      title: 'How long are drafts kept?',
      origin: 'choice-search',
      score_check: { status: 'required' },
    });
    expect(packet.options[0]!.spec_edits).toEqual([]);
    expect(blockers()[0]).toContain(`Answer ${questions[0]} first`);
  });

  it.each([
    ['is gone', null],
    ['cannot be read', '{ not json'],
    ['holds no answer', '{}'],
  ])('INV-1: a found choice still stops the freeze when its decision file %s', (_name, text) => {
    const [id] = search({ found: [FOUND] }).questions;
    const pendingFile = join(root, '.paqad/decisions/pending', `${id}.json`);
    rmSync(pendingFile);
    if (text !== null) {
      mkdirSync(join(root, '.paqad/decisions/resolved'), { recursive: true });
      writeFileSync(join(root, '.paqad/decisions/resolved', `${id}.json`), text);
    }
    expect(blockers()).toEqual([expect.stringContaining(`The decision file of ${id} is missing`)]);
    expect(blockers()[0]).toContain(FOUND.question);
  });

  it('INV-1: an unreadable open decision still stops the freeze', () => {
    const [id] = search({ found: [FOUND] }).questions;
    writeFileSync(join(root, '.paqad/decisions/pending', `${id}.json`), '{ not json');
    expect(blockers()[0]).toContain(`The decision file of ${id} is missing or cannot be read`);
  });

  it('INV-1: an open question of the search stops the freeze when the search record is lost', () => {
    const [id] = search({ found: [FOUND] }).questions;
    rmSync(join(root, featureFilePath(dir, 'choices')));
    search();
    expect(blockers()).toEqual([expect.stringContaining(`Answer ${id} first`)]);
  });

  it('AC-59: a lost question and the ones that wait for it are asked again', () => {
    const second = { ...FOUND, question: 'Who may delete a draft?' };
    const [id] = search({ found: [FOUND, second] }).questions;
    rmSync(join(root, '.paqad/decisions/pending', `${id}.json`));
    const [again, ...rest] = askLostChoices(root, dir);
    expect(rest).toEqual([]);
    expect(again).not.toBe(id);
    expect(pending().map(({ packet }) => [packet.id, packet.title])).toEqual([
      [again, FOUND.question],
    ]);
    expect(blockers()).toEqual([
      expect.stringContaining(`Answer ${again} first`),
      expect.stringContaining(`waits until ${again}`),
    ]);
    expect(askLostChoices(root, dir)).toEqual([]);

    rmSync(join(root, '.paqad/decisions/pending', `${again}.json`));
    write(SPEC.replace(`${EXPIRE}\n`, ''));
    expect(askLostChoices(root, dir)).toEqual([]);
    expect(blockers()).toEqual([expect.stringContaining('The spec changed after the search')]);
  });

  it('INV-1: a found choice with no decision at all stops the freeze', () => {
    search({ found: [FOUND] });
    const record = readChoiceRecord(root, dir)!;
    writeChoiceRecord(root, dir, {
      ...record,
      found: [{ ...record.found[0]!, decision_id: null }],
    });
    for (const { packet } of pending()) {
      rmSync(join(root, '.paqad/decisions/pending', `${packet.id}.json`));
    }
    expect(blockers()).toEqual([expect.stringContaining('It has no decision')]);
  });

  it.each([
    ['CH-1: Drafts have titles.', 'Drafts have titles.'],
    ['- FR-1: The page lists drafts.', '- FR-1: The page lists drafts.'],
  ])('AC-83: a found choice on %j keeps the request quote out of its decision', (words, kept) => {
    search({ found: [{ ...FOUND, spec_words: words.replace(/^- /u, '') }] });
    const { context } = pending()[0]!.packet;
    expect(context).toMatch(new RegExp(`It says: ${kept}$`, 'u'));
    expect(JSON.stringify(pending())).not.toContain('A draft has a title');
  });

  it.each([
    ['question', { question: 'Is "a draft has a title" enough?' }],
    [
      'options[0].label',
      { options: [{ label: 'A draft has a title', now: true }, FOUND.options[1]] },
    ],
    [
      'options[1].description',
      {
        options: [
          FOUND.options[0],
          { ...FOUND.options[1], description: 'So a draft  has a title.' },
        ],
      },
    ],
    [
      'options[1].spec_edits[0].after',
      {
        options: [
          FOUND.options[0],
          {
            label: 'Titles too',
            spec_edits: [
              {
                heading: '## Functional requirements',
                before: EXPIRE,
                after: '- FR-2: A draft has a title.',
              },
            ],
          },
        ],
      },
    ],
  ])('AC-83: refuses a found choice whose %s repeats a request quote', (field, change) => {
    brief();
    expect(() => record({ quotes: [quote], found: [{ ...FOUND, ...change }] })).toThrow(
      `found[0].${field} repeats words of the request`,
    );
    expect(pending()).toEqual([]);
  });

  const short = (words: string, question: string, more = '') => {
    write(SPEC.replace('"A draft has a title"', `"${words}"`).replace(EXPIRE, `${EXPIRE}${more}`));
    writeRequest(root, dir, `Keep a ${words}.`);
    brief();
    return () => record({ quotes: [quote], found: [{ ...FOUND, question }] });
  };
  it('AC-83: a short quote used whole is refused, an everyday word is not', () => {
    expect(short('list of drafts', 'Is the list of drafts cleaned?')).toThrow(/repeats words/);
    expect(short('blue', 'Is a blue draft deleted?')).not.toThrow();
  });

  it.each([
    ['30 days', 'Is 30 days enough?', ''],
    ['list of drafts', 'Is the list of drafts cleaned?', '\n- FR-3: The list of drafts is short.'],
  ])('AC-83: the words "%s" that the spec itself needs stay usable', (words, question, more) => {
    expect(short(words, question, more)).not.toThrow();
  });

  it('AC-83: an option may keep request words that its spec line already holds', () => {
    const line = '- FR-3: A draft has a title of 50 letters.';
    write(SPEC.replace(EXPIRE, `${EXPIRE}\n${line}`));
    const after = line.replace('50', '80');
    search({
      found: [
        {
          spec_words: 'of 50 letters',
          question: 'How long is the longest name?',
          options: [
            { label: '50 letters', now: true },
            {
              label: '80 letters',
              spec_edits: [{ heading: '## Functional requirements', before: line, after }],
            },
          ],
        },
      ],
    });
    expect(pending()).toHaveLength(1);
  });

  it('AC-83: the context of a choice line that equals its quote leaves the quote out', () => {
    write(SPEC.replace('CH-1: Drafts have titles.', 'CH-1: A draft has a title.'));
    search({ found: [{ ...FOUND, spec_words: 'CH-1: A draft has a title.' }] });
    expect(pending()[0]!.packet.context).toMatch(/It says: \[request words\]\.$/u);
  });

  it('AC-83: the context of a found line hides the words that a choice quotes', () => {
    const line = '- FR-3: A draft has a title of 50 letters.';
    write(SPEC.replace(EXPIRE, `${EXPIRE}\n${line}`));
    search({ found: [{ ...FOUND, spec_words: 'of 50 letters' }] });
    expect(pending()[0]!.packet.context).toMatch(/It says: - FR-3: \[request words\] of 50/u);
  });

  it('AC-45: masks an email address and a key and keeps the finding', () => {
    const key = `ghp_${'a1B2'.repeat(6)}`;
    write(SPEC.replace('after 30 days', 'after 30 days by ann@example.com'));
    const line = EXPIRE.replace('after 30 days', 'after 30 days by ann@example.com');
    search({
      found: [
        {
          spec_words: 'by ann@example.com',
          question: `Who deletes with ${key}?`,
          options: [
            { label: 'As now', now: true },
            {
              label: 'Ask bob@example.com',
              spec_edits: [{ heading: '## Functional requirements', before: line, after: null }],
            },
          ],
        },
      ],
    });
    const saved = JSON.stringify(pending());
    expect(pending()).toHaveLength(1);
    expect(saved).not.toContain('example.com');
    expect(saved).not.toContain(key);
    expect(saved).toContain('[email]');
    expect(saved).toContain('Who deletes with [key]');
  });

  it('AC-44: refuses no id, an id the hook did not give, the spec writer and the raiser', () => {
    brief();
    expect(() => recordChoices(root, dir, { quotes: [quote] })).toThrow(/export SE_AGENT_ID/);
    vi.stubEnv('SE_AGENT_ID', 'typed-by-hand');
    expect(() => recordChoices(root, dir, { quotes: [quote] })).toThrow(/start hook recorded/);

    appendFeatureStageRow(root, SES, dir, {
      kind: 'stage_start',
      stage: 'specification',
      agent_id: 'finder-1',
    });
    expect(() => record({ quotes: [quote] })).toThrow(/worked on the spec/);
  });

  it('AC-44: refuses an agent that raised a decision it judges', () => {
    vi.stubEnv('SE_AGENT_ID', 'finder-1');
    const { id } = createPendingDecision(root, {
      category: 'architecture-path',
      title: 'Where are drafts kept?',
      context: 'Drafts need a home.',
      options: [
        { option_key: 'db', label: 'Database' },
        { option_key: 'file', label: 'File' },
      ],
    });
    vi.stubEnv('SE_AGENT_ID', '');
    resolvePendingDecision(root, id, 'db');
    write(`${SPEC}\nCH-2: In the database. Source: ${id}, db.\n`);
    expect(() => search()).toThrow(/raised a decision/);
  });

  it('AC-44: says so when the spec writer had no id', () => {
    search();
    expect(readChoiceRecord(root, dir)!.runs[0]).toMatchObject({
      agent_id: 'finder-1',
      separate: true,
      writer_known: false,
    });
  });

  it('AC-48: one brief is recorded once, so a second result never hides the first', () => {
    brief();
    record({ quotes: [{ ...quote, verdict: 'no' }] });
    expect(blockers()).toEqual([expect.stringContaining('it does not settle')]);
    expect(() =>
      asFinder(root, SES, () => recordChoices(root, dir, { quotes: [quote] }), 'finder-2'),
    ).toThrow(/Read the brief first/);
    expect(() => brief()).toThrow(/Nothing in the spec changed/);
    expect(blockers()).toEqual([expect.stringContaining('it does not settle')]);
    expect(readChoiceRecord(root, dir)!.runs).toHaveLength(1);
  });

  it('AC-43: a refused result keeps its brief, so the same finder can correct it', () => {
    brief();
    expect(() => record({ quotes: [] })).toThrow(/no verdict/);
    expect(record({ quotes: [quote] })).toMatchObject({ search: 'full', quotes: 1 });
  });

  it('AC-48: names a quote that does not settle and a decision the spec does not follow', () => {
    const { id } = createPendingDecision(root, {
      category: 'architecture-path',
      title: 'Where are drafts kept?',
      context: 'Drafts need a home.',
      options: [
        { option_key: 'db', label: 'Database' },
        { option_key: 'file', label: 'File' },
      ],
    });
    resolvePendingDecision(root, id, 'db');
    write(`${SPEC}\n## More\n\nCH-2: Kept in a file. Source: ${id}, db.\n`);
    const spec_words = 'The page lists drafts.';
    search({
      quotes: [{ choice_id: 'CH-1', verdict: 'no', spec_words }],
      decisions: [{ decision_id: id, verdict: 'differs', spec_words }],
    });
    const found = blockers();
    expect(found).toHaveLength(2);
    expect(found[0]).toContain('CH-1 quotes "A draft has a title"');
    expect(found[0]).toContain(spec_words);
    expect(found[1]).toContain(id);
    expect(found[1]).toContain('Make the spec say what the chosen option says');
  });

  it('AC-57: blank lines, trailing spaces and the kind of line break need no search', () => {
    search();
    write(SPEC.replace('## Invariants', '\n\n## Invariants').replace(DRAFTS, `${DRAFTS}   `));
    expect(blockers()).toEqual([]);
    write(SPEC.replace(/\n/g, '\r\n'));
    expect(blockers()).toEqual([]);
  });

  it('AC-57, AC-58: other edits are searched twice, then the line is named', () => {
    search({ quotes: [quote] });
    const edit = (text: string) => write(SPEC.replace(DRAFTS, `- FR-1: ${text}`));
    edit('The page lists the drafts.');
    expect(blockers()[0]).toContain('The page lists the drafts.');
    const printed = brief();
    expect(printed).toMatchObject({ search: 'follow-up', judge_quotes: ['CH-1'] });
    expect(printed.spec_lines.map((line) => line.text)).not.toContain(
      '- INV-1: A draft never shows to others.',
    );
    expect(printed.request).toBe(REQUEST);
    expect(search()).toMatchObject({ search: 'follow-up', found: 0 });
    expect(pending()).toEqual([]);
    expect(blockers()).toEqual([]);
    expect(() => brief()).toThrow(/Nothing in the spec changed/);

    edit('The page lists all drafts.');
    search();
    edit('The page lists old drafts.');
    expect(blockers()[0]).toMatch(/lists old drafts.*Put the line back/u);
    expect(() => search()).toThrow(/Put the line back/);

    writeRequest(root, dir, 'Show old drafts only.');
    expect(blockers()[0]).toContain('The saved request changed');
    expect(search()).toMatchObject({ search: 'full' });
    expect(blockers()).toEqual([]);
  });

  it('AC-48: a yes for a quote does not cover the choice once its line says something else', () => {
    search();
    write(SPEC.replace('CH-1: Drafts have titles.', 'CH-1: Drafts older than a year are deleted.'));
    expect(brief()).toMatchObject({ search: 'follow-up', judge_quotes: ['CH-1'] });
    expect(() => record({ found: [] })).toThrow(/quotes has no verdict for CH-1/);
    record({ quotes: [{ ...quote, verdict: 'no' }] });
    expect(blockers()).toEqual([expect.stringContaining('it does not settle')]);
  });

  it('AC-57: a quote whose choice and words did not change is not judged again', () => {
    search();
    write(SPEC.replace(DRAFTS, '- FR-1: The page lists the drafts.'));
    expect(brief()).toMatchObject({ search: 'follow-up', judge_quotes: [] });
  });

  it('AC-48: a same for a decision does not cover the spec once a line changed', () => {
    const { id } = createPendingDecision(root, {
      category: 'architecture-path',
      title: 'How many drafts does the page show?',
      context: 'The list can be long.',
      options: [
        { option_key: 'twenty', label: 'At most 20' },
        { option_key: 'all', label: 'Every draft' },
      ],
    });
    resolvePendingDecision(root, id, 'twenty');
    const few = SPEC.replace(DRAFTS, '- FR-1: The page lists at most 20 drafts.').replace(
      '## Invariants',
      `- CH-2: A short list. Source: ${id}, twenty.\n\n## Invariants`,
    );
    write(few);
    search();
    expect(blockers()).toEqual([]);
    write(few.replace('at most 20 drafts', 'every draft'));
    expect(brief().judge_decisions).toMatchObject([{ decision_id: id, chosen: 'At most 20' }]);
    const spec_words = 'The page lists every draft.';
    record({
      quotes: brief().judge_quotes.map(() => quote),
      decisions: [{ decision_id: id, verdict: 'differs', spec_words }],
    });
    expect(blockers()).toEqual([expect.stringContaining(spec_words)]);
  });

  it('AC-57: a removed line is searched too', () => {
    search();
    write(SPEC.replace(`${EXPIRE}\n`, ''));
    expect(blockers()[0]).toContain(EXPIRE);
    expect(brief()).toMatchObject({ removed_lines: [{ text: EXPIRE }] });
  });

  it('AC-51: two runs with no saved result keep the freeze closed and give the reason', () => {
    const payload = { session_id: SES };
    recordRatingAgentStart(root, { kind: 'choice-finder', agentId: 'f-1', payload });
    expect(blockers()[0]).toContain('Hand back and name paqad-choice-finder');
    recordRatingAgentStart(root, { kind: 'choice-finder', agentId: 'f-2', payload });
    expect(blockers()[0]).toContain('ran 2 times and ended with no saved result');
  });

  it('AC-60: on Claude Code without the finder it says to start a new session', () => {
    onHost('claude-code');
    vi.stubEnv('HOME', root);
    expect(blockers()[0]).toContain('Start a new session to continue.');
    expect(blockers()[0]).toContain('Nobody else does this search');
  });

  it('AC-61: on a host with no agents the writer searches and a person confirms the list', () => {
    onHost('windsurf');
    expect(blockers()[0]).toContain('search the spec yourself');
    choicesBrief(root, dir, 'spec.md');
    const { separate, questions } = recordChoices(root, dir, {
      quotes: [quote],
      found: [FOUND],
      read_as_settled: [{ text: 'Titles are short', why: 'Common sense' }],
    });
    expect(separate).toBe(false);
    const { packet } = pending().find((row) => row.packet.id === questions[0])!;
    expect(packet.search_not_separate).toBe(true);

    vi.stubEnv('SE_AGENT_ID', '');
    write(SPEC);
    resolveFound(questions[0]!);
    const [list] = blockers();
    for (const text of [
      'CH-1:',
      'INV-1:',
      'Read as settled: Titles are short',
      '--signed-off-by',
    ]) {
      expect(list).toContain(text);
    }
    expect(blockers('alice')).toEqual([]);
  });

  it('AC-61: auto never takes a question from a search that was not separate', () => {
    const verdict = autoEligibility(root, {
      id: 'D-1',
      search_not_separate: true,
      score_check: { status: 'done' },
      recommendation: 'a',
      scores: { a: { stars: 5, lenses: [] } },
    } as never);
    expect(verdict.eligible).toBe(false);
  });
});
