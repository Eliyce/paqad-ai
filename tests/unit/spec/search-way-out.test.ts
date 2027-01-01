import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createSpecChoicesCommand } from '@/cli/commands/spec-choices.js';
import { resolvePauseDecision } from '@/dashboard/approvals.js';
import {
  addWriteInOption,
  createPendingDecision,
  readContractDecisions,
  readPendingContractPacket,
  resolvePendingDecision,
} from '@/decisions/authoring.js';
import { checkDecision, suggestEarlierAnswer } from '@/decisions/earlier-answers.js';
import { recordRatingAgentStart } from '@/decisions/rating-agents.js';
import { overruleDecision } from '@/decisions/overrule.js';
import { AUTO_SNAPSHOT_FILE, recordAutoAtStart } from '@/decisions/scoring/auto.js';
import { takeAutoPick } from '@/decisions/scoring/auto-pick.js';
import { decisionRoad } from '@/decisions/scoring/road.js';
import { markQuestionNotRated } from '@/decisions/scoring/score-check.js';
import { featureChangeKey } from '@/feature-evidence/paths.js';
import { currentFeature, openFeatureChange } from '@/feature-evidence/stage-ledger.js';
import { recoverAnswers, specLineWriter } from '@/spec/answer-lines.js';
import { readChoiceFacts } from '@/spec/choice-facts.js';
import { readChoiceRecord } from '@/spec/choice-record.js';
import { choiceLines } from '@/spec/choice-lines.js';
import { extractChoices } from '@/spec/spec-choices.js';
import { buildFeatureSpec } from '@/spec/feature-spec-builder.js';
import { evaluateSpecFreeze, freezeSpec } from '@/spec/spec-freeze.js';
import { readSearchFacts } from '@/spec/search-facts.js';
import { recordStageAgentStart } from '@/stage-isolation/subagent-completion.js';
import { buildQuestionRound } from '@/spec-pipeline/round.js';
import { writeRequest } from '@/spec-pipeline/run-store.js';

import { option, rateFirst, scoreFile } from '../decisions/scoring/fixtures.js';
import { searchSpec } from '../../shared/choice-list.js';

const SES = 'ses_way_out';
const REQUEST = 'Keep a list of drafts. A draft has a title.';
const HEADING = '## Functional requirements';
const LIST = '- FR-1: The page lists drafts.';
const EXPIRE = '- FR-2: A draft is deleted after 30 days.';
const KEEP = '- FR-2: A draft is kept for ever.';
const WEEK = '- FR-2: A draft is deleted after a week.';
const QUOTED = '- CH-1: Drafts have titles. Source: request, "A draft has a title".';
const MAX_STEPS = 12;

type Pick = 'now' | 'other' | 'back';

const specText = (...choices: string[]): string =>
  [
    '# Drafts',
    '',
    HEADING,
    '',
    LIST,
    EXPIRE,
    '',
    '## Acceptance criteria',
    '',
    '- AC-1: Given a draft, when the page opens, then it shows. (proof: automated)',
    '',
    '## Invariants',
    '',
    '- INV-1: A draft never shows to others.',
    '',
    '## Choices',
    '',
    ...choices,
    '',
  ].join('\n');

interface Line {
  heading: string;
  text: string;
}
interface Form {
  changed_lines: Line[];
  removed_lines: Line[];
  choices: { choice_id: string }[];
}

describe('every refusal of the freeze names a way out that works', () => {
  let root: string;
  let dir: string;

  beforeEach(() => {
    vi.stubEnv('SE_SESSION', SES);
    vi.stubEnv('SE_AGENT_ID', '');
    root = mkdtempSync(join(tmpdir(), 'paqad-way-out-'));
    mkdirSync(join(root, '.paqad'), { recursive: true });
    openFeatureChange(root, SES, { adapter: 'claude-code', title: 'Drafts', ulidSeed: 5 });
    dir = currentFeature(root, SES)!;
    writeRequest(root, dir, REQUEST);
    write(specText(QUOTED));
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    process.exitCode = undefined;
    rmSync(root, { recursive: true, force: true });
  });

  const write = (text: string) => writeFileSync(join(root, 'spec.md'), text);
  const text = () => readFileSync(join(root, 'spec.md'), 'utf8');
  const change = (from: string, to: string) => {
    expect(text()).toContain(from);
    write(text().replace(from, to));
  };
  let known = '';
  const search = (result: Record<string, unknown> = {}) => {
    known = text();
    return searchSpec(root, SES, 'spec.md', result);
  };
  const pending = () => readContractDecisions(root).filter(({ status }) => status === 'pending');

  function freeze() {
    const markdown = text();
    const built = buildFeatureSpec({
      spec_id: 'S-1',
      spec_file: 'spec.md',
      spec_markdown: markdown,
    });
    const spec = {
      ...built,
      invariants: built.invariants.map((entry) => ({ ...entry, confirmed: true })),
    };
    const facts = readSearchFacts({
      projectRoot: root,
      dirName: dir,
      spec,
      markdown,
      request: REQUEST,
      signedBy: null,
    });
    const checks = { choices: readChoiceFacts(root, dir, spec.choices!, facts) };
    return { spec, checks, blockers: evaluateSpecFreeze(spec, null, checks).blockers };
  }
  const blockers = (): string[] => {
    recoverAnswers(root);
    return freeze().blockers;
  };

  async function choices(...args: string[]): Promise<{ out: string; error: string }> {
    const out: string[] = [];
    const error: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((line: unknown) => void out.push(String(line)));
    vi.spyOn(console, 'error').mockImplementation((line: unknown) => void error.push(String(line)));
    await createSpecChoicesCommand().parseAsync([...args, '--project-root', root], {
      from: 'user',
    });
    process.exitCode = undefined;
    return { out: out.join('\n'), error: error.join('\n') };
  }

  function useFollowUps(): void {
    for (const words of ['The page lists the drafts.', 'The page lists drafts.']) {
      change(/- FR-1: .*/u.exec(text())![0], `- FR-1: ${words}`);
      search();
    }
  }

  const followUps = () =>
    readChoiceRecord(root, dir)!.runs.filter((run) => run.kind === 'follow-up').length;

  function decision(options = ['Keep for ever', 'Delete'], category = 'architecture-path'): string {
    return createPendingDecision(root, {
      category,
      title: 'How long are drafts kept?',
      context: 'Drafts pile up.',
      options: options.map((label, index) => ({ option_key: `o-${index + 1}`, label })),
    }).id;
  }

  function answer(id: string, label?: string): void {
    const packet = readPendingContractPacket(root, id)!;
    if (packet.earlier_check?.status === 'required') {
      suggestEarlierAnswer(root, id, { none: true, reason: 'another matter' });
    }
    if (packet.score_check?.status === 'required') markQuestionNotRated(root, id, 'a test');
    const option = packet.options.find((entry) => entry.label === label) ?? packet.options[0]!;
    resolvePendingDecision(root, id, option.option_key, '', {
      specLines: specLineWriter(root),
    });
    known = text();
  }

  async function form(): Promise<Form> {
    return JSON.parse((await choices('ask')).out) as Form;
  }

  async function ask(question: Record<string, unknown>): Promise<string> {
    const file = join(root, '.paqad/tmp/high-table/question.json');
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(file, JSON.stringify(question));
    const { out, error } = await choices('ask', file);
    expect(error).toBe('');
    expect(existsSync(file)).toBe(false);
    return (JSON.parse(out) as { asked: string }).asked;
  }

  const addLine = { heading: HEADING, before: null, after: '- FR-9: Another way.' };

  async function askAsPrinted(message: string, pick: Pick): Promise<void> {
    const printed = await form();
    const choice = /"choice_id": "(CH-\d+)"/u.exec(message)?.[1];
    const [added] = printed.changed_lines;
    const [gone] = printed.removed_lines;
    const line = added ?? gone;
    const isChoice = line !== undefined && line.text.includes('CH-');
    const plainEdit = (): object => {
      if (line === undefined || isChoice || line.text === line.heading) return addLine;
      return added === undefined
        ? { heading: line.heading, before: null, after: line.text }
        : { heading: added.heading, before: added.text, after: gone?.text ?? null };
    };
    const id = await ask({
      ...(choice === undefined ? {} : { choice_id: choice }),
      ...(choice === undefined ? { spec_words: line!.text } : {}),
      question: 'Which way is right?',
      options: [
        { label: 'As the spec says now', now: true },
        { label: 'The other way', spec_edits: [plainEdit()] },
      ],
    });
    answer(id, pick === 'other' ? 'The other way' : 'As the spec says now');
  }

  async function follow(message: string, pick: Pick): Promise<void> {
    const open = /Answer (D-[0-9A-Z]{26}) first/u.exec(message)?.[1];
    if (open !== undefined) return answer(open);
    if (pick === 'back' && message.includes('Put the line back as it was')) return write(known);
    if (message.includes('paqad-ai spec choices ask')) return askAsPrinted(message, pick);
    if (message.includes('To ask it again, run: paqad-ai spec choices brief')) {
      const { error } = await choices('brief');
      expect(error).toBe('');
      return;
    }
    if (message.includes('Hand back and name paqad-choice-finder')) return void search();
    if (message.includes('Give each choice its own number')) {
      const at = text().lastIndexOf('- CH-1:');
      return write(`${text().slice(0, at)}- CH-7:${text().slice(at + 7)}`);
    }
    if (message.includes('Keep one of them')) {
      return write(text().replace(/\nNo choices:.*/u, ''));
    }
    throw new Error(`The message names no step this test knows: ${message}`);
  }

  async function walk(pick: Pick): Promise<string[]> {
    const seen: string[] = [];
    while (seen.length < MAX_STEPS) {
      const [message] = blockers();
      if (message === undefined) return seen;
      seen.push(message);
      await follow(message, pick);
    }
    throw new Error(`The freeze is still closed after:\n${seen.join('\n')}`);
  }

  const words = 'The page lists';
  const followed = (id: string) => `- CH-2: Drafts stay. Source: ${id}, o-1.`;
  const lastVerdict = (verdicts: Record<string, unknown>) => {
    change(LIST, '- FR-1: The page lists the drafts.');
    search(verdicts);
    change('- FR-1: The page lists the drafts.', LIST);
    search(verdicts);
  };
  const answeredDecision = (): string => {
    const id = decision();
    answer(id);
    write(specText(QUOTED, followed(id)));
    return id;
  };
  const named = (source: string) => {
    useFollowUps();
    change(QUOTED, `- CH-1: Drafts have titles.${source}`);
  };
  const FOUND = {
    spec_words: 'A draft is deleted after 30 days.',
    question: 'How long are drafts kept?',
    options: [
      { label: 'Delete after 30 days', now: true },
      {
        label: 'Keep for ever',
        spec_edits: [{ heading: HEADING, before: EXPIRE, after: KEEP }],
      },
    ],
  };
  const overruledAnswer = (): void => {
    const id = decision();
    resolvePendingDecision(root, id, 'o-1', '', { decidedBy: { kind: 'ai', agent: 'auto' } });
    write(specText(QUOTED, followed(id)));
    search();
    useFollowUps();
    overruleDecision(root, id, 'o-2', 'Too much space', SES, specLineWriter(root));
  };

  const refusals: Record<string, () => void> = {
    'no search yet': () => undefined,
    'a changed line with a follow-up left': () => {
      search();
      change(EXPIRE, WEEK);
    },
    'an open question': () => void search({ found: [FOUND] }),
    'two questions on one line': () =>
      void search({ found: [FOUND, { ...FOUND, question: 'Who deletes a draft?' }] }),
    'a lost question': () => {
      const [id] = search({ found: [FOUND] }).questions;
      rmSync(join(root, '.paqad/decisions/pending', `${id}.json`));
    },
    'a no for a quote, follow-ups left': () =>
      void search({ quotes: [{ choice_id: 'CH-1', verdict: 'no', spec_words: words }] }),
    'a no for a quote on the last search': () => {
      const quotes = [{ choice_id: 'CH-1', verdict: 'no', spec_words: words }];
      search({ quotes });
      lastVerdict({ quotes });
    },
    'an unsure for a quote on the last search': () => {
      search({ quotes: [{ choice_id: 'CH-1', verdict: 'unsure', spec_words: words }] });
      lastVerdict({ quotes: [{ choice_id: 'CH-1', verdict: 'unsure', spec_words: words }] });
    },
    'a decision the spec differs from on the last search': () => {
      const decision_id = answeredDecision();
      search();
      lastVerdict({ decisions: [{ decision_id, verdict: 'differs', spec_words: words }] });
    },
    'the same decision after the author fixed the line': () => {
      const decision_id = answeredDecision();
      search();
      lastVerdict({ decisions: [{ decision_id, verdict: 'differs', spec_words: words }] });
      change(EXPIRE, KEEP);
    },
    'a third edit': () => {
      search();
      useFollowUps();
      change(EXPIRE, WEEK);
    },
    'a third edit that adds a line': () => {
      search();
      useFollowUps();
      change(EXPIRE, `${EXPIRE}\n- FR-3: A draft has a colour.`);
    },
    'a third edit that removes a line': () => {
      search();
      useFollowUps();
      change(`${EXPIRE}\n`, '');
    },
    'a third edit that adds a heading': () => {
      search();
      useFollowUps();
      write(`${text()}\n## Drafts are deleted at night\n`);
    },
    'a third edit of a line other choices were judged on': () => {
      search({
        quotes: [
          { choice_id: 'CH-1', verdict: 'yes', spec_words: 'A draft is deleted after 30 days.' },
        ],
      });
      useFollowUps();
      change(EXPIRE, WEEK);
    },
    'a choice line that lost its source': () => {
      search();
      named('');
    },
    'a choice line with an unknown decision': () => {
      search();
      named(` Source: D-01JAAAAAAAAAAAAAAAAAAAAAAA, a.`);
    },
    'a choice line with an unknown rule': () => {
      search();
      named(' Source: RL-aaaa.');
    },
    'a choice line with words the request does not hold': () => {
      search();
      named(' Source: request, "Delete old drafts".');
    },
    'a choice line that names a decision made by hand': () => {
      search();
      const id = decision();
      answer(id);
      named(` Source: ${id}, o-1.`);
    },
    'a choice line with the wrong option': () => {
      search();
      const id = decision();
      answer(id);
      named(` Source: ${id}, o-2.`);
    },
    'a choice line with an overruled answer': overruledAnswer,
    'one number for two choices': () => {
      search();
      useFollowUps();
      change(QUOTED, `${QUOTED}\n- CH-1: Titles are short. Source: request, "has a title".`);
    },
    'choices and a "No choices:" line': () => {
      search();
      useFollowUps();
      write(`${text()}\nNo choices: none.\n`);
    },
    'a new choice line with no source': () => {
      search();
      useFollowUps();
      change(QUOTED, `${QUOTED}\n- CH-2: Drafts go.`);
    },
  };

  describe.each(Object.keys(refusals))('AC-48, AC-58: %s', (name) => {
    it.each(['now', 'other', 'back'] as const)(
      'ends in a passed freeze, picking %s',
      async (pick) => {
        refusals[name]!();
        expect(blockers().length).toBeGreaterThan(0);
        await walk(pick);
        expect(blockers()).toEqual([]);
        expect(followUps()).toBeLessThanOrEqual(2);
        expect(pending()).toEqual([]);
      },
    );
  });

  async function thirdEdit(): Promise<void> {
    search();
    useFollowUps();
    change(EXPIRE, WEEK);
  }
  const weekQuestion = {
    spec_words: WEEK,
    question: 'How long are drafts kept?',
    options: [
      { label: 'A week', now: true },
      { label: '30 days', spec_edits: [{ heading: HEADING, before: WEEK, after: EXPIRE }] },
    ],
  };

  it('AC-58: the answer keeps the new line, and the frozen record lists it as added later', async () => {
    await thirdEdit();
    answer(await ask(weekQuestion), 'A week');
    expect(text()).toContain(WEEK);
    const { spec, checks } = freeze();
    const frozen = freezeSpec(spec, {
      signed_off_by: 'alice',
      frozen_at: '2026-12-01T00:00:00.000Z',
      checks,
    });
    expect(frozen.choices!.search!.lines_added_later).toContain(WEEK);
    expect(frozen.choices!.listed.at(-1)!.text).toBe('How long are drafts kept? A week.');
  });

  it('AC-58: the answer puts the old line back', async () => {
    await thirdEdit();
    answer(await ask(weekQuestion), '30 days');
    expect(text()).toContain(EXPIRE);
    expect(text()).not.toContain(WEEK);
    expect(blockers()).toEqual([]);
  });

  it('INV-1: an answer settles only its own line, and only while the spec still says it', async () => {
    await thirdEdit();
    change(LIST, '- FR-1: The page lists old drafts.');
    const id = await ask(weekQuestion);
    expect(blockers()).toEqual([expect.stringContaining(`Answer ${id} first`)]);
    answer(id, 'A week');
    expect(blockers()).toEqual([expect.stringContaining('The page lists old drafts.')]);
    change('- FR-1: The page lists old drafts.', LIST);
    expect(blockers()).toEqual([]);
    const settled = text();
    change(WEEK, `${WEEK}\n${EXPIRE}`);
    expect(blockers()).toEqual([expect.stringContaining(EXPIRE)]);
    write(settled);
    change(WEEK, EXPIRE);
    expect(blockers()).toEqual([expect.stringContaining(WEEK)]);
    change(EXPIRE, '- FR-2: A draft is deleted at once.');
    expect(blockers()).toEqual([expect.stringContaining('deleted at once')]);
  });

  it('AC-58: a later answer on the same line makes the earlier choice due again', async () => {
    await thirdEdit();
    answer(await ask(weekQuestion), 'A week');
    const day = '- FR-2: A draft is deleted after a day.';
    change(WEEK, day);
    answer(
      await ask({
        ...weekQuestion,
        spec_words: day,
        question: 'Is a day enough?',
        options: [
          { label: 'A day', now: true },
          { label: 'A week', spec_edits: [{ heading: HEADING, before: day, after: WEEK }] },
        ],
      }),
      'A day',
    );
    expect(blockers()).toEqual([expect.stringContaining('"choice_id": "CH-2"')]);
    await walk('now');
    expect(text()).not.toContain('How long are drafts kept?');
  });

  it('AC-48: a write-in answer names no lines, so its choice is asked again with them', async () => {
    await thirdEdit();
    const id = await ask(weekQuestion);
    markQuestionNotRated(root, id, 'a test');
    const key = addWriteInOption(root, id, 'Two weeks');
    resolvePendingDecision(root, id, key, '', { specLines: specLineWriter(root) });
    expect(blockers()[0]).toContain(WEEK);
    await walk('now');
    expect(blockers()).toEqual([]);
  });

  it('AC-57: a changed line is searched, not asked, while a follow-up is left', async () => {
    search();
    change(EXPIRE, WEEK);
    const file = join(root, 'question.json');
    writeFileSync(file, JSON.stringify(weekQuestion));
    expect((await choices('ask', file)).error).toContain('search it first');
    expect(pending()).toEqual([]);
  });

  it.each([
    ['a line that did not change', { ...weekQuestion, spec_words: words }, /changed line/],
    ['neither a line nor a choice', { ...weekQuestion, spec_words: undefined }, /spec_words/],
    ['a choice that is not there', { ...weekQuestion, choice_id: 'CH-9' }, /CH-9 is not in/],
    ['no option for now', { ...weekQuestion, options: [weekQuestion.options[1]] }, /two to four/],
    ['no object', [], /one object/],
  ])('AC-58: refuses a question about %s', async (_name, question, problem) => {
    await thirdEdit();
    const file = join(root, 'question.json');
    writeFileSync(file, JSON.stringify(question));
    expect((await choices('ask', file)).error).toMatch(problem);
    expect(pending()).toEqual([]);
    expect(existsSync(file)).toBe(true);
  });

  it('AC-58: one line is asked once at a time', async () => {
    await thirdEdit();
    const id = await ask(weekQuestion);
    const file = join(root, 'question.json');
    writeFileSync(file, JSON.stringify(weekQuestion));
    expect((await choices('ask', file)).error).toContain(`${id} already asks about this line`);
    expect(pending()).toHaveLength(1);
  });

  it('AC-58: a lost question about a changed line is asked again', async () => {
    await thirdEdit();
    const id = await ask(weekQuestion);
    rmSync(join(root, '.paqad/decisions/pending', `${id}.json`));
    await walk('now');
    expect(text()).toContain(WEEK);
  });

  const contextOf = (id: string) => readPendingContractPacket(root, id)!.context;
  const askRaw = async (question: object) => {
    const file = join(root, 'question.json');
    writeFileSync(file, JSON.stringify(question));
    return (await choices('ask', file)).error;
  };

  it('INV-1, INV-8: a question shows the choice it replaces next to the line it asks about', async () => {
    const quotes = [{ choice_id: 'CH-1', verdict: 'no', spec_words: words }];
    write(specText('- CH-1: Drafts go after 30 days. Source: request, "A draft has a title".'));
    search({ quotes });
    useFollowUps();
    change(EXPIRE, WEEK);
    const id = await ask({ ...weekQuestion, choice_id: 'CH-1', question: 'Which colour is it?' });
    expect(contextOf(id)).toBe(
      `The spec says now: "${WEEK}" The answer replaces the choice CH-1: "Drafts go after 30 days." The answer also settles that these lines are gone: "${EXPIRE}"`,
    );
    markQuestionNotRated(root, id, 'a test');
    expect(checkDecision(root, id)).toMatchObject({ question: { context: contextOf(id) } });
  });

  it('AC-83: a question hides the request words that another choice quotes', async () => {
    const repeats = (id: string) => `- CH-1: So a draft has a title. Source: ${id}, o-1.`;
    const named = '- FR-3: A draft has a title, always.';
    const old = decision(['A draft has a title', 'Delete']);
    answer(old);
    write(specText(repeats(old), QUOTED.replace('CH-1', 'CH-2')));
    search();
    useFollowUps();
    change(EXPIRE, named);
    const signOff = choiceLines(extractChoices(text()), { local: false });
    expect(signOff[0]).toContain('CH-1: So [request words].');
    const [now, other] = weekQuestion.options;
    const question = {
      question: 'What is a draft called?',
      choice_id: 'CH-1',
      spec_words: named,
      options: [now, { ...other, spec_edits: [{ heading: HEADING, before: named, after: WEEK }] }],
    };
    const id = await ask(question);
    expect(contextOf(id)).toBe(
      `The spec says now: "- FR-3: [request words], always." The answer replaces the choice CH-1: "So [request words]." It replaces ${old}, which a person answered with "[request words]".`,
    );
    rmSync(join(root, '.paqad/decisions/pending', `${id}.json`));
    await choices('brief');
    expect(pending()).toHaveLength(1);
    expect(pending()[0]!.packet.context).not.toContain('has a title');
  });

  it('AC-83: a question hides the words that a choice taken out of the spec quotes', async () => {
    const quoting = QUOTED.replace('CH-1', 'CH-2');
    write(specText('- CH-1: So a draft has a title. Source: RL-12.', quoting));
    search();
    useFollowUps();
    change(`${quoting}\n`, '');
    const id = await ask({
      ...weekQuestion,
      choice_id: 'CH-1',
      spec_words: quoting,
      options: [
        { label: '30 days', now: true },
        { label: 'A week', spec_edits: [{ heading: HEADING, before: EXPIRE, after: WEEK }] },
      ],
    });
    expect(contextOf(id)).toContain('the choice CH-1: "So [request words]."');
    expect(contextOf(id)).not.toContain('has a title');
  });

  it('INV-1, INV-8: a question shows every other changed line its answer settles', async () => {
    const staff = '- FR-3: All staff read every draft.';
    const gone = '- FR-4: A draft has an owner.';
    write(text().replace(EXPIRE, `${EXPIRE}\n${gone}`));
    search();
    useFollowUps();
    change(EXPIRE, WEEK);
    change(gone, staff);
    const [now, other] = weekQuestion.options;
    const withEdit = (after: string) => ({
      ...weekQuestion,
      options: [
        now,
        {
          ...other,
          spec_edits: [...other!.spec_edits!, { heading: HEADING, before: staff, after }],
        },
      ],
    });
    for (const same of [staff, `${staff} `]) {
      expect(await askRaw(withEdit(same))).toContain('spec_edits[1] changes nothing');
    }
    expect(pending()).toEqual([]);
    const id = await ask(withEdit(gone));
    expect(contextOf(id)).toContain(`The answer also settles these changed lines: "${staff}"`);
    expect(contextOf(id)).toContain(
      `The answer also settles that these lines are gone: "${EXPIRE}", "${gone}"`,
    );
    answer(id, 'A week');
    expect(blockers()).toEqual([]);
  });

  it('INV-1: a changed line the question did not show stays open', async () => {
    await thirdEdit();
    const staff = '- FR-3: All staff read every draft.';
    change(WEEK, `${WEEK}\n${staff}`);
    const id = await ask(weekQuestion);
    expect(contextOf(id)).not.toContain(staff);
    answer(id, 'A week');
    expect(blockers()).toEqual([expect.stringContaining(staff)]);
  });

  function autoOn(): void {
    mkdirSync(join(root, '.paqad/configs'), { recursive: true });
    writeFileSync(join(root, '.paqad/configs/decisions.yaml'), 'schema_version: 1\nauto: true\n');
    writeFileSync(join(root, 'package.json'), '{\n  "name": "x"\n}\n');
    rmSync(join(root, AUTO_SNAPSHOT_FILE), { force: true });
    recordAutoAtStart(root, featureChangeKey(dir));
  }
  const rate = (id: string) => {
    const keys = readPendingContractPacket(root, id)!.options.map((entry) => entry.option_key);
    rateFirst(root, id, scoreFile(...keys.map((key) => option(key))));
  };
  const answerAsAi = (id: string) =>
    resolvePendingDecision(
      root,
      id,
      readPendingContractPacket(root, id)!.options[0]!.option_key,
      '',
      {
        decidedBy: { kind: 'ai', agent: 'paqad-auto' },
        specLines: specLineWriter(root),
      },
    );

  it('AC-61, INV-7: auto leaves a question of the spec author to a person on every road', async () => {
    autoOn();
    await thirdEdit();
    const id = await ask(weekQuestion);
    rate(id);
    const packet = readPendingContractPacket(root, id)!;
    const found = { ...packet, search_not_separate: undefined };
    expect(decisionRoad(root, found).step).toBe('adjudicator');
    const person = { step: 'person', reason: expect.stringContaining('only a person answers') };
    expect(takeAutoPick(root, id)).toMatchObject({
      taken: false,
      reason: person.reason,
      next_step: { step: 'person' },
    });
    expect(checkDecision(root, id)).toMatchObject({ next_step: person });
    expect(buildQuestionRound(root, dir).packets).toMatchObject([{ id, next_step: person }]);
    expect(() => answerAsAi(id)).toThrow(/only a person answers/);
    answer(id, 'A week');
    expect(blockers()).toEqual([]);
  });

  it('AC-61, INV-7: a refusal while a stage agent counts as running names Approvals, which works', async () => {
    await thirdEdit();
    const id = await ask(weekQuestion);
    markQuestionNotRated(root, id, 'a test');
    const payload = { session_id: SES, agent_id: 'writer-1', agent_type: 'paqad-specification' };
    expect(recordStageAgentStart({ projectRoot: root, payload })).toBe(true);
    expect(() => answer(id, 'A week')).toThrow(
      'If a stopped agent still counts as running, a person can answer in Approvals.',
    );
    resolvePauseDecision(root, { decisionId: id, chosenOptionKey: 'a-week' });
    expect(pending()).toEqual([]);
  });

  it('AC-61, INV-7: a question asked again after it was lost still waits for a person', async () => {
    await thirdEdit();
    const id = await ask(weekQuestion);
    rmSync(join(root, '.paqad/decisions/pending', `${id}.json`));
    await choices('brief');
    expect(pending()).toMatchObject([{ packet: { search_not_separate: true } }]);
  });

  it.each([
    ['architecture-path', 'intake.requirement'],
    ['analytics.pii_consent', 'analytics.pii_consent'],
  ])('INV-3, INV-7: an AI answer never replaces one of a person, category %s', async (was, now) => {
    const old = decision(undefined, was);
    answer(old);
    write(specText(QUOTED, followed(old)));
    search();
    const id = await ask({
      ...weekQuestion,
      spec_words: undefined,
      choice_id: 'CH-2',
      options: [
        { label: '30 days', now: true },
        { label: 'A week', spec_edits: [{ heading: HEADING, before: EXPIRE, after: WEEK }] },
      ],
    });
    expect(contextOf(id)).toBe(
      `The answer replaces the choice CH-2: "Drafts stay." It replaces ${old}, which a person answered with "Keep for ever".`,
    );
    expect(readPendingContractPacket(root, id)!.category).toBe(now);
    const before = text();
    markQuestionNotRated(root, id, 'a test');
    if (readPendingContractPacket(root, id)!.earlier_check) {
      suggestEarlierAnswer(root, id, { none: true, reason: 'another matter' });
    }
    expect(() => answerAsAi(id)).toThrow(/only a person answers/);
    expect(text()).toBe(before);
    answer(id, 'A week');
    expect(text()).toContain(WEEK);
  });

  it('INV-7: a question names an AI answer it replaces as one of AI', async () => {
    const old = decision();
    resolvePendingDecision(root, old, 'o-1', '', { decidedBy: { kind: 'ai', agent: 'auto' } });
    write(specText(QUOTED, followed(old)));
    search();
    const id = await ask({
      ...weekQuestion,
      spec_words: undefined,
      choice_id: 'CH-2',
      options: [
        { label: '30 days', now: true },
        { label: 'A week', spec_edits: [{ heading: HEADING, before: EXPIRE, after: WEEK }] },
      ],
    });
    expect(contextOf(id)).toMatch(
      /It replaces D-\w+, which .+ \(AI\) answered with "Keep for ever"/u,
    );
  });

  it.each([
    ['a changed line', '- FR-3: A draft has a name.'],
    ['a removed line', null],
  ])('AC-58: gives an older line with request words back after %s', async (_name, after) => {
    const older = '- FR-3: A draft has a title.';
    write(text().replace(EXPIRE, `${EXPIRE}\n${older}`));
    search();
    useFollowUps();
    write(text().replace(`${older}\n`, after === null ? '' : `${after}\n`));
    const back = (line: string) => ({
      spec_words: after ?? older,
      question: 'What is a draft called?',
      options: [
        { label: 'As it is', now: true },
        { label: 'As before', spec_edits: [{ heading: HEADING, before: after, after: line }] },
      ],
    });
    expect(await askRaw(back(`${older} It is short.`))).toContain('Say it in your own words');
    answer(await ask(back(older)), 'As before');
    expect(text()).toContain(older);
    expect(blockers()).toEqual([]);
  });

  it.each<[string, () => void, string]>([
    [
      'the choice finder',
      () => {
        const payload = { session_id: SES };
        recordRatingAgentStart(root, { kind: 'choice-finder', agentId: 'finder-9', payload });
        vi.stubEnv('SE_AGENT_ID', 'finder-9');
      },
      'The choice finder cannot ask its own question',
    ],
    [
      'a frozen spec',
      () =>
        writeFileSync(
          join(root, '.paqad/ledger/feature-evidence', dir, 'specification.json'),
          JSON.stringify({ frozen: true }),
        ),
      'The spec is frozen',
    ],
    [
      'a changed request',
      () => void writeRequest(root, dir, 'Delete old drafts.'),
      'The saved request changed',
    ],
  ])('AC-58: no question is asked for %s', async (_name, prepare, problem) => {
    await thirdEdit();
    prepare();
    expect(await askRaw(weekQuestion)).toContain(problem);
    expect(pending()).toEqual([]);
  });
});
