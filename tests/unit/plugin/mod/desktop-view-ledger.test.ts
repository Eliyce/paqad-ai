import { describe, expect, it } from 'vitest';

import {
  ANSWER_TOAST,
  CLAIMS_LATER,
  COST_COUNTING,
  COST_COUNTING_MONEY,
  COUNTING_WORDS,
  costWords,
  NOT_COUNTED_WORDS,
  RECORD_LATER,
  RECORD_NOTHING_YET,
  recordTime,
  SHAPED_LATER,
  UNREADABLE,
  buildDesktopLedger,
  claimsView,
  costView,
  deliveryView,
  ledgerIsLive,
  ledgerSubtitle,
  ledgerAutoTab,
  ledgerTabs,
  localTime,
  recordView,
  tableView,
  NOTHING_TO_PROVE,
  trustView,
  workflowLedger,
  type DesktopLedgerInput,
} from '../../../../runtime/claude-plugin/mod/desktop-view.ts';
import { IDLE_LIVE } from '../../../../runtime/claude-plugin/mod/live.ts';
import { parseSnapshot } from '../../../../runtime/claude-plugin/mod/model.ts';
import { OLD_RECORD_NOTE, trustStage } from '../../../../runtime/claude-plugin/mod/trust.ts';
import {
  FAST_ORD_490,
  FULL_ORD_501,
  NOW,
  OTHER_WORKFLOW,
  costRecord,
  fileText,
  ord501Table,
  snapshot,
  stages,
} from '../../../../runtime/claude-plugin/mod/test/fixtures.ts';
import type { PaqadHudSnapshot } from '../../../../runtime/claude-plugin/mod/types/index.d.ts';

type Raw = Record<string, unknown>;

const parse = (raw: Raw): PaqadHudSnapshot => parseSnapshot(fileText(raw))!;

const NUMBER = 702;
const PR = `PR #${NUMBER}`;
const ISSUE = String(600 + 25);

const SHIP0 = {
  commits: 0,
  commit_decision: null,
  merge_commit: null,
  push: null,
  pr: null,
  ci: null,
};

const PR_OPEN = {
  ...SHIP0,
  commits: 2,
  push: { state: 'pushed', branch: 'feat/seed' },
  pr: { number: NUMBER, url: 'https://example.test/pull/seven' },
  pr_url: 'https://example.test/pull/seven',
  pr_state: 'open',
  pr_title: 'Seed stage helpers',
  pr_additions: 412,
  pr_deletions: 87,
};

const OPEN: Raw = {
  ...FULL_ORD_501,
  stages: stages({}),
  table: null,
  gates: [],
  flags: [],
  claims: [],
  decisions: { pending: [], resolved: 0 },
  ship: SHIP0,
  verdict: null,
  gates_expected: ['change-completeness', 'code-tests-lint', 'mutation-testing'],
  proof: undefined,
  delivery_plan: { commit: true, push: true, pr: true, ci: true, merge: true, reason: null },
};

const open = (over: Raw = {}) => parse(snapshot({ ...OPEN, ...over }));

const verdict = (kind: string, word: string, reasons: string[] = []) => ({
  schema: 'paqad.hud-verdict/1',
  kind,
  word,
  reasons,
});

const gate = (name: string, verdictWord: string, strength: string | null = 'deterministic') => ({
  name,
  required: verdictWord !== 'not-required',
  strength,
  verdict: verdictWord,
});

const conflict = { id: 'D-1', category: 'spec.expert_conflict', question: 'Email?' };

function ledger(over: Partial<DesktopLedgerInput> = {}) {
  return buildDesktopLedger({
    snapshot: open(),
    unbound: false,
    unavailable: false,
    tab: null,
    now: NOW,
    specText: null,
    ...over,
  });
}

describe('AC-19: the Ledger tabs', () => {
  it('AC-18 are equal whole-number widths, Table for High Table when six show, Delivery for ships, Decisions last', () => {
    const sat = ledgerTabs(open({ table: ord501Table('frozen') }), 'trust');
    expect(sat.map((tab) => [tab.id, tab.label, tab.width])).toEqual([
      ['trust', 'Trust', '16%'],
      ['table', 'Table', '16%'],
      ['ships', 'Delivery', '16%'],
      ['record', 'Record', '16%'],
      ['cost', 'Cost', '16%'],
      ['decisions', 'Decisions', '16%'],
    ]);
    expect(sat.filter((tab) => tab.shown).map((tab) => tab.id)).toEqual(['trust']);
    const without = ledgerTabs(open(), 'table');
    expect(without.map((tab) => tab.label)).toEqual([
      'Trust',
      'Delivery',
      'Record',
      'Cost',
      'Decisions',
    ]);
    expect(without.every((tab) => tab.width === '20%')).toBe(true);
    expect(without.find((tab) => tab.shown)?.id).toBe('trust');
    expect(ledgerTabs(open(), 'cost').find((tab) => tab.shown)?.id).toBe('cost');
    expect(sat.some((tab) => tab.label.includes('(shown)'))).toBe(false);
  });

  it('opens with the subtitle naming the change', () => {
    expect(ledgerSubtitle(open())).toBe('What happened, with proof  ·  ORD-501');
    expect(ledgerSubtitle(null)).toBe('What happened, with proof');
  });
});

describe('AC-21: a finished stage reads as done', () => {
  it('a complete or redone stage is "Done" with a green check, never "Recorded"', () => {
    const view = trustView(parse(FULL_ORD_501));
    expect(view.stages.every((stage) => stage.mark === '✓')).toBe(true);
    expect(JSON.stringify(view.stages)).not.toContain('Recorded');
    const fast = trustView(parse(FAST_ORD_490));
    expect(fast.stages.map((stage) => stage.mark)).toEqual(['✓', null, null]);
  });
});

describe('AC-23 (spec): the High Table tab comes forward when the table is the live thing', () => {
  const sitting = (phase: 'writing' | 'chief' | 'frozen') =>
    open({ table: ord501Table(phase), stages: stages({ specification: 'running' }) });

  it('brings High Table forward once when a seat writes, then leaves the tab alone', () => {
    const first = ledgerAutoTab(sitting('writing'), 'trust', null);
    expect(first.tab).toBe('table');
    expect(first.sitting).toMatchObject({ forwarded: true, picked: false });
    const again = ledgerAutoTab(sitting('chief'), 'trust', first.sitting);
    expect(again.tab).toBeNull();
  });

  it('never switches once the person picked a tab during the sitting', () => {
    const start = ledgerAutoTab(sitting('writing'), 'cost', {
      key: ledgerAutoTab(sitting('writing'), 'cost', null).sitting!.key,
      forwarded: false,
      picked: true,
    });
    expect(start.tab).toBeNull();
  });

  it('a quiet table ends the sitting, so the next sitting may come forward again', () => {
    const done = ledgerAutoTab(sitting('frozen'), 'trust', {
      key: 'x',
      forwarded: true,
      picked: true,
    });
    expect(done).toEqual({ tab: null, sitting: null });
  });
});

describe('AC-20: the Trust tab', () => {
  it('AC-34: groups the proof by the lane stages with steps inside, and no light, ring or reason', () => {
    const view = trustView(parse(FULL_ORD_501));
    expect(Object.keys(view).sort()).toEqual(
      [
        'claims',
        'empty',
        'flags',
        'gaps',
        'gates',
        'ledgerNote',
        'note',
        'repairs',
        'stages',
      ].sort(),
    );
    expect(view.stages.map((stage) => [stage.words, stage.word, stage.tone])).toEqual([
      ['Plan', 'Done', 'pass'],
      ['Spec', 'Done', 'pass'],
      ['Build', 'Done', 'pass'],
      ['Review', 'Done', 'pass'],
      ['Checks', 'Done', 'pass'],
      ['Docs', 'Done', 'pass'],
    ]);
    expect(view.stages[1]!.steps.map((step) => [step.mark, step.words, step.detail])).toEqual([
      ['done', 'Grounded in the code', '8 references'],
      ['done', 'Experts seated', '7 experts'],
      ['done', 'Questions answered', '4 of 4'],
      ['done', 'Spec frozen', '6 criteria'],
    ]);
    expect(view.stages[4]!.gates.map((row) => [row.words, row.word, row.tone])).toEqual([
      ['Every criterion has a test', 'Pass', 'pass'],
      ['Tests, types and lint pass', 'Pass', 'pass'],
      ['Tests catch real mutations', 'Not required', 'dim'],
      ['Quality did not drop', 'Pass', 'pass'],
    ]);
    expect(JSON.stringify(view)).not.toMatch(/Safe to merge|required gates pass|REQUIRED/);
  });

  it('AC-35 and AC-36: a fast-lane change shows Plan, Build and Checks in order, and no other stage', () => {
    const view = trustView(parse(FAST_ORD_490));
    expect(view.stages.map((stage) => [stage.words, stage.word, stage.tone])).toEqual([
      ['Plan', 'Done', 'pass'],
      ['Build', 'Running', 'acc'],
      ['Checks', 'Not yet', 'dim'],
    ]);
    expect(view.stages[1]!.steps.map((step) => step.mark)).toEqual(['done', 'done', 'not-yet']);
    expect(view.stages[2]!.gates.every((row) => row.word === 'Not judged yet')).toBe(true);
  });

  it('AC-35: no Trust line repeats the band headline', () => {
    for (const raw of [FAST_ORD_490, FULL_ORD_501]) {
      const snap = parse(raw);
      const words = JSON.stringify(trustView(snap));
      expect(words).not.toContain(snap.headline.text);
    }
  });

  it('AC-37: says there is nothing to prove yet with no change', () => {
    expect(trustView(parse(snapshot({ route: 'feature-development' }))).empty).toBe(
      NOTHING_TO_PROVE,
    );
    expect(trustView(open({ proof: [] })).empty).toBe(NOTHING_TO_PROVE);
    expect(trustView(parse(FULL_ORD_501)).empty).toBeNull();
  });

  it('AC-33: one neutral line per paqad record gap and one dim repair line, never a flag', () => {
    const view = trustView(
      open({
        record_gaps: ['paqad could not record every stage of this change'],
        repairs: [
          { what: 'inferred the Build stage from the edits', at: null },
          { what: 'closed the stale Review stage', at: null },
        ],
      }),
    );
    expect(view.gaps).toEqual(['paqad could not record every stage of this change']);
    expect(view.repairs).toBe(
      'paqad repaired its own record: inferred the Build stage from the edits; closed the stale Review stage',
    );
    expect(view.flags).toEqual([]);
  });

  it('AC-31: an old snapshot with no proof shows only its recorded gates, inventing no pass', () => {
    const view = trustView(
      open({
        verdict: verdict('fail', 'x'),
        gates: [
          gate('code-tests-lint', 'fail'),
          gate('custom-gate', 'pass'),
          gate('stage-evidence', 'pass'),
          gate('mutation-testing', 'pending'),
        ],
      }),
    );
    expect(view.stages).toEqual([]);
    expect(view.note).toBe(OLD_RECORD_NOTE);
    expect(view.gates).toEqual([
      { key: 'code-tests-lint', words: 'Tests, types and lint pass', word: 'Fail', tone: 'fail' },
    ]);
    expect(trustView(open()).empty).toBe(NOTHING_TO_PROVE);
  });

  it('R-8: lists at most four claims with their proving tests, then how many more', () => {
    const claim = (id: string, verdictWord: string) => ({
      kind: 'acceptance',
      id,
      label: `${id} holds`,
      test_id: verdictWord === 'pass' ? `tests/${id}.test.ts` : null,
      verdict: verdictWord,
    });
    const five = claimsView(
      open({
        claims: ['AC-1', 'AC-2', 'AC-3', 'AC-4', 'AC-5', 'AC-6'].map((id) => claim(id, 'pass')),
      }),
    );
    expect(five.rows).toHaveLength(4);
    expect(five.rows[0]).toEqual({
      key: 'AC-1',
      id: 'AC-1',
      label: 'AC-1 holds',
      sub: 'tests/AC-1.test.ts',
      word: 'Proven',
      tone: 'pass',
    });
    expect(five.more).toBe('+2 more, all proven');
    const mixed = claimsView(
      open({
        claims: [
          ...['AC-1', 'AC-2', 'AC-3', 'AC-4'].map((id) => claim(id, 'pass')),
          claim('AC-5', 'missing'),
        ],
      }),
    );
    expect(mixed.more).toBe('+1 more');
    const missing = claimsView(open({ claims: [claim('AC-1', 'missing')] }));
    expect(missing.rows[0]).toMatchObject({
      sub: 'No proving test recorded',
      word: 'Not proven',
      tone: 'dim',
    });
    expect(missing.more).toBeNull();
    const fix = claimsView(
      open({
        claims: [{ kind: 'fix-proof', label: 'Red only', test_id: 't', verdict: 'inconclusive' }],
      }),
    );
    expect(fix.rows[0]).toMatchObject({
      id: null,
      key: 'fix-proof-0',
      word: 'Not proven',
      tone: 'cau',
    });
    expect(claimsView(open())).toEqual({ rows: [], more: null, empty: CLAIMS_LATER });
    expect(claimsView(open({ stages: stages({ specification: 'complete' }) })).empty).toBe(
      'No claim recorded for this change.',
    );
  });

  it('lists the open flags', () => {
    expect(trustView(open({ flags: [{ id: 'f', text: 'one flag' }] })).flags).toEqual([
      { id: 'f', text: 'one flag' },
    ]);
    expect(trustView(parse(snapshot({ route: 'feature-development' }))).flags).toEqual([]);
  });

  it('keeps a rule stop as history, not as a question for you', () => {
    const block = { text: 'x', rule: 'RL-13', file: 'src/x.ts' };
    expect(trustView(open({ last_block: block })).flags).toEqual([
      { id: 'rule-stop', text: 'A rule stopped an edit to src/x.ts.' },
    ]);
    expect(trustView(open({ last_block: { ...block, used: true } })).flags).toEqual([
      { id: 'rule-stop', text: 'A rule stopped an edit to src/x.ts. It was answered.' },
    ]);
    expect(trustView(open({ last_block: { text: 'x' } })).flags).toEqual([
      { id: 'rule-stop', text: 'A rule stopped an edit.' },
    ]);
  });
});

describe('AC-21: the High Table tab', () => {
  const SPEC = [
    '# Spec',
    '- FR-1: The start hook writes the brief',
    '- FR-2: Each stage reads its model',
    '- AC-1: Given x, then y',
    '- NFR-1: A large export stays fast',
    'Not a line',
  ].join('\n');

  it('draws the ring, the summary and the seats with their details', () => {
    const view = tableView(open({ table: ord501Table('landing') }), null)!;
    expect(view.ring.slice(0, 2)).toEqual([
      { label: 'PO', state: 'done', findings: 2 },
      { label: 'AA', state: 'writing', findings: null },
    ]);
    expect(view.alt).toBe('3 of 7 notes landed');
    expect(view.summary).toEqual({
      notes: '3 of 7 notes',
      findings: '5 findings',
      picked: '3 picked for this change',
      standing: '4 always at the table',
    });
    expect(view.seats[0]).toEqual({
      role: 'product-owner',
      initials: 'PO',
      words: 'Product owner',
      picked: false,
      word: '2m 05s · 2 findings',
      tone: 'dim',
      details: [
        'standing expert (always at the table)',
        'Note: ~900 tokens of its 4K budget',
        'Run: 21.4K tokens (exact, from Claude Code)',
        'Track record: on 6 earlier changes, changed the spec on 4, had nothing to add on 1, about 2,300 tokens each.',
      ],
    });
    expect(view.seats[1]).toMatchObject({
      word: 'writing…',
      tone: 'acc',
      details: ['standing expert (always at the table)'],
    });
    expect(view.seats[4]).toMatchObject({ initials: 'SA', picked: true });
    const seated = tableView(open({ table: ord501Table('seated') }), null)!;
    expect(seated.seats[0]).toMatchObject({ word: 'seated', tone: 'dim' });
    expect(seated.chiefView.light).toEqual({
      signal: 'idle',
      title: 'Listening',
      why: 'Rules when all 7 notes have landed',
    });
  });

  it('shows the chief by its state, with the conflicts and the chat prompt while it needs answers', () => {
    const needs = tableView(
      open({
        table: ord501Table('ruled'),
        decisions: { pending: [conflict, conflict], resolved: 0 },
      }),
      null,
    )!;
    expect(needs.chief).toBe('needs');
    expect(needs.chiefView.light).toEqual({
      signal: 'attention',
      title: 'Waiting for your answer',
      why: 'Ruled in 2m 00s · 28.5K tokens',
    });
    expect(needs.chiefView.conflicts[0]?.target).toBe('Customer email in the export');
    expect(needs.chiefView.answer).toBe('Walk me through the 2 open decisions');
    expect(ANSWER_TOAST).toBe(
      'Type your answers in the chat. The questions are in the High Table tab.',
    );
    const approved = tableView(open({ table: ord501Table('frozen') }), null)!;
    expect(approved.chiefView).toMatchObject({ state: 'done', conflicts: [], answer: null });
    expect(approved.chiefView.light.title).toBe('Approved');
    expect(approved.chiefView.light.why).toMatch(/^After your \d+ answers? · 28.5K tokens$/);
    const ruling = tableView(open({ table: ord501Table('chief') }), null)!;
    expect(ruling.chiefView.light).toEqual({
      signal: 'accent',
      title: 'Ruling',
      why: 'The chief architect is reading the notes.',
    });
  });

  it('credits each spec line to the experts who shaped it, after the freeze', () => {
    const frozen = tableView(open({ table: ord501Table('frozen') }), SPEC)!;
    expect(frozen.shaped.rows.length).toBeGreaterThan(0);
    const first = frozen.shaped.rows[0]!;
    expect(first.who).toMatch(/^[A-Z]{2}( · [A-Z]{2})*$/);
    expect(frozen.shaped.empty).toBeNull();
    expect(frozen.shaped.total).toBe('2 of 3 spec lines came from an expert note.');
    const fr1 = frozen.shaped.rows.find((row) => row.id === 'FR-1');
    if (fr1) expect(fr1.line).toBe('The start hook writes the brief');
    expect(frozen.shaped.rows.find((row) => row.id === 'NFR-1')?.line).toBe(
      'A large export stays fast',
    );
    expect(frozen.shaped.rows.find((row) => row.id === 'INV-1')?.line).toBe('INV-1');
    expect(tableView(open({ table: ord501Table('frozen') }), null)!.shaped.total).toBeNull();
    const whole = [
      ...Array.from({ length: 8 }, (_, index) => `- FR-${index + 1}: Line ${index + 1}`),
      '- FR-1: The same line again',
      '- AC-1: A criterion',
      '- NFR-1: Not counted',
      '- INV-1: Not counted',
    ].join('\n');
    expect(tableView(open({ table: ord501Table('frozen') }), whole)!.shaped.total).toBe(
      '8 of 9 spec lines came from an expert note.',
    );
    expect(tableView(open({ table: ord501Table('ruled') }), SPEC)!.shaped).toEqual({
      rows: [],
      total: null,
      empty: SHAPED_LATER,
    });
    expect(tableView(open(), SPEC)).toBeNull();
  });
});

describe('AC-22: the Delivery tab', () => {
  it('draws one block per step of the plan, with commits own and inherited, PR size, CI jobs and the PR link', () => {
    const view = deliveryView(
      open({
        stages: stages({ development: 'complete' }),
        ship: {
          ...PR_OPEN,
          files_changed: 14,
          all_green: true,
          commit_list: [
            { sha: 'a1c9e2f0aa', subject: 'Seed stage helpers', own: true },
            { sha: '64e4c85bbb', subject: 'Upgrade changes from main', own: false },
          ],
          ci: {
            state: 'pass',
            done: 2,
            total: 2,
            jobs: [
              {
                name: 'lint',
                conclusion: 'SUCCESS',
                started_at: '2026-10-18T08:50:00.000Z',
                completed_at: '2026-10-18T08:50:38.000Z',
              },
              {
                name: 'unit',
                conclusion: 'SUCCESS',
                started_at: '2026-10-18T08:50:00.000Z',
                completed_at: '2026-10-18T08:51:52.000Z',
              },
            ],
          },
        },
      }),
    );
    expect(view.empty).toBeNull();
    expect(view.blocks.map((block) => [block.label, block.title, block.sub, block.right])).toEqual([
      ['Edit', 'Edit', '14 files changed by this change', null],
      ['Commit', 'Commits', '2 by this change', null],
      ['Push', 'Push', 'feat/seed on origin', null],
      ['PR', 'Pull request', `#${NUMBER} Seed stage helpers`, '+412 −87'],
      ['CI', 'CI', 'All 2 checks passed in 1m 52s', null],
    ]);
    expect(view.blocks[1]!.commits).toEqual([
      { sha: 'a1c9e2f', subject: 'Seed stage helpers', own: true },
    ]);
    expect(view.blocks[4]!.jobs).toEqual([
      { name: 'lint', time: '38s', tone: 'dim', share: 1 },
      { name: 'unit', time: '1m 52s', tone: 'dim', share: 1 },
    ]);
    expect(view.blocks.filter((block) => block.link !== null)).toHaveLength(1);
    expect(view.blocks[3]!.link).toEqual({
      href: 'https://example.test/pull/seven',
      text: `Open ${PR}`,
    });
  });

  it('says what has not happened yet, and runs the CI meters by job state', () => {
    const early = deliveryView(open());
    expect(early.blocks.map((block) => block.sub)).toEqual([
      'Code changes start after the spec is frozen.',
      'None of yours yet',
      'After Checks and Docs',
      'Opened after the push',
      'Runs on the pull request',
    ]);
    expect(early.blocks.every((block) => !block.reached)).toBe(true);
    const running = deliveryView(
      open({
        stages: stages({ development: 'running' }),
        ship: {
          ...PR_OPEN,
          pr_additions: null,
          ci: {
            state: 'pending',
            done: 1,
            total: 4,
            jobs: [
              { name: 'a', status: 'COMPLETED', conclusion: 'FAILURE' },
              { name: 'b', status: 'QUEUED' },
              { name: 'c', status: 'IN_PROGRESS' },
              { name: 'd', conclusion: 'SUCCESS' },
            ],
          },
        },
      }),
    );
    expect(running.blocks[0]!.sub).toBeNull();
    expect(running.blocks[3]!.right).toBeNull();
    expect(running.blocks[4]).toMatchObject({ sub: '1 of 4 checks green', ci: 0.25 });
    expect(running.blocks[4]!.jobs).toEqual([
      { name: 'a', time: 'failed', tone: 'fail', share: 1 },
      { name: 'b', time: 'queued', tone: 'dim', share: 0 },
      { name: 'c', time: 'running', tone: 'dim', share: null },
      { name: 'd', time: 'done', tone: 'dim', share: 1 },
    ]);
    const failed = deliveryView(open({ ship: { ...SHIP0, push: { state: 'failed' } } }));
    expect(failed.blocks[2]!.sub).toBe('The push failed');
    const merged = deliveryView(
      open({
        ship: {
          ...PR_OPEN,
          merged: true,
          pr_state: 'merged',
          ci: { state: 'pass', done: 1, total: 1 },
        },
      }),
    );
    expect(merged.blocks.map((block) => block.label)).not.toContain('Merge');
    expect(merged.blocks[3]!.link).toBeNull();
    expect(merged.blocks[4]!.sub).toBe('All 1 checks passed');
    expect(deliveryView(parse(snapshot({ route: 'feature-development' })))).toEqual({
      blocks: [],
      empty: 'Nothing to deliver yet.',
    });
    expect(
      deliveryView(
        open({
          delivery_plan: {
            commit: false,
            push: false,
            pr: false,
            ci: false,
            merge: false,
            reason: 'x',
          },
        }),
      ).blocks.map((block) => block.label),
    ).toEqual(['Edit']);
  });

  it('keeps Edit reached and running while a real edit is in progress after Build', () => {
    const live = { ...IDLE_LIVE, editing: { toolUseId: 'tu', file: '/repo/a.ts' } };
    const built = open({ stages: stages({ development: 'complete' }) });
    const edit = (view: ReturnType<typeof deliveryView>) =>
      view.blocks.find((block) => block.label === 'Edit')!;
    expect(edit(deliveryView(built, live))).toMatchObject({ state: 'run', reached: true });
    expect(edit(deliveryView(built)).state).toBe('done');
    const shown = ledger({ snapshot: built, live });
    if (shown.kind !== 'feature') throw new Error('expected the feature ledger');
    expect(edit(shown.delivery)).toMatchObject({ state: 'run', reached: true });
  });
});

describe('AC-9 / AC-10: earlier work and the start point in the Delivery tab', () => {
  it('shows commits already on the branch as one quiet line, never in the list', () => {
    const view = deliveryView(
      open({
        stages: stages({ development: 'running' }),
        ship: {
          ...SHIP0,
          commits: 1,
          inherited_count: 2,
          commit_list: [
            { sha: 'a1c9e2f0aa', subject: 'Seed stage helpers', own: true },
            { sha: '64e4c85bbb', subject: 'Earlier work', own: false },
            { sha: '75f5d96ccc', subject: 'More earlier work', own: false },
          ],
        },
      }),
    );
    const commits = view.blocks.find((block) => block.label === 'Commit')!;
    expect(commits.commits.map((commit) => commit.sha)).toEqual(['a1c9e2f']);
    expect(commits.note).toBe('Branch already had 2 commits from earlier work.');
    expect(deliveryView(open()).blocks.find((block) => block.label === 'Commit')!.note).toBeNull();
  });

  it('names the fallback base and says when the starting files are unknown', () => {
    const edit = (start: Raw | null) =>
      deliveryView(open({ stages: stages({ development: 'running' }), start_point: start }))
        .blocks[0]!.note;
    expect(edit({ source: 'start_commit', base: null, files_known: true })).toBeNull();
    expect(edit(null)).toBeNull();
    expect(edit({ source: 'fallback-base', base: 'main', files_known: true })).toBe(
      'Measured from main: where this change started was not recorded.',
    );
    expect(edit({ source: 'fork-point', base: 'release', files_known: true })).toBe(
      'Measured from where the branch left release: where this change started was not recorded.',
    );
    expect(edit({ source: 'start_commit', base: null, files_known: false })).toBe(
      'The files already in the tree when this change opened are unknown.',
    );
  });
});

describe('a claim with a test that has not run yet', () => {
  it('reads "Has a test, not run yet" in dim, never green', () => {
    const view = claimsView(
      open({
        claims: [
          {
            kind: 'acceptance',
            id: 'AC-1',
            label: 'binds',
            test_id: 'tests/a.test.ts',
            verdict: 'mapped',
          },
        ],
      }),
    );
    expect(view.rows[0]).toMatchObject({ word: 'Has a test, not run yet', tone: 'dim' });
  });
});

describe('AC-11 / AC-12: the Record names each decision, dated, newest first', () => {
  const at = (time: string, day = '18') => `2026-10-${day}T${time}:00.000Z`;
  const entry = (when: string, kind: string, fields: Raw = {}) => ({
    at: when,
    kind,
    stage: null,
    note: null,
    ...fields,
  });

  it('one row per decision, with its id, a full date and time, newest first', () => {
    const view = recordView(
      open({
        timeline: [
          entry(at('11:30', '16'), 'decision_opened', {
            decision: 'D-7',
            subject: 'Which format?',
          }),
          entry(at('08:00'), 'stage_start', { stage: 'planning' }),
          entry(at('09:10'), 'decision_answered', { decision: 'D-7' }),
        ],
      }),
    );
    expect(view.rows.map((row) => row.text)).toEqual([
      'D-7 answered',
      'Plan started',
      'D-7 opened: Which format?',
    ]);
    expect(view.rows.map((row) => row.time)).toEqual([
      recordTime(at('09:10')),
      recordTime(at('08:00')),
      recordTime(at('11:30', '16')),
    ]);
    expect(recordTime(at('11:30', '16'))).not.toBe(recordTime(at('11:30')));
  });

  it('an open change with no decisions and no stage events says so in one plain line', () => {
    expect(recordView(open({ timeline: [entry(at('08:00'), 'open')] }))).toEqual({
      rows: [],
      empty: RECORD_NOTHING_YET,
    });
  });
});

describe('AC-27 / NFR-7: the Cost tab before any token is counted', () => {
  const zero = { input: 0, output: 0, cache_read: 0, cache_write: 0, total: 0 };
  const open0 = (window: Raw) =>
    open({
      cost: costRecord({ tokens: zero, usd: null, unpriced_models: [], by_stage: [], window }),
    });

  it('shows a counting state, never "0 tokens" or "No money figure", while the window is open', () => {
    const view = costView(
      open0({ from: '2026-10-18T08:00:00.000Z', to: '2026-10-18T08:01:00.000Z', sealed: false }),
    )!;
    expect(view.total).toBe(COST_COUNTING);
    expect(view.money).toBe(COST_COUNTING_MONEY);
    expect(`${view.total} ${view.money}`).not.toMatch(/0 tokens|No money figure/);
    expect(costWords(open0({ sealed: false }).cost)).toBe(COST_COUNTING);
  });

  it('a sealed window with nothing in it reads as final', () => {
    const view = costView(open0({ from: 'a', to: 'b', sealed: true, sealed_by: 'close' }))!;
    expect(view.total).toBe('0 tokens');
  });

  it('the seat drill-down and the Cost tab read the same figure for a seat', () => {
    const table = ord501Table('frozen') as { seats: Array<Record<string, unknown>> };
    const seat = table.seats[0]!;
    const exact = {
      input: 10,
      output: 9990,
      cache_read: 150000,
      cache_write: 10000,
      total: 170000,
    };
    const snap = open({
      table: { ...table, seats: [{ ...seat, tokens: exact, tokens_exact: true }] },
      cost: costRecord({
        by_expert: [{ role: seat.role, tokens: exact, usd: null, exact: true }],
      }),
    });
    const row = costView(snap)!.table.find((meter) => meter.key === seat.role)!;
    expect(row.right.split(' ')[0]).toBe('170K');
    const seatRow = tableView(snap).seats.find((entry) => entry.role === seat.role)!;
    expect(seatRow.details.join(' ')).toContain('Run: 170K tokens (exact, from Claude Code)');
  });
});

describe('AC-23: the Record and Cost tabs', () => {
  const at = (time: string) => `2026-10-18T${time}:00.000Z`;
  const entry = (time: string, kind: string, fields: Raw = {}) => ({
    at: at(time),
    kind,
    stage: null,
    note: null,
    ...fields,
  });

  it('says each event of the change in words, at local time', () => {
    const view = recordView(
      open({
        timeline: [
          entry('08:00', 'open', { issue: ISSUE, title: 'seed stage helpers', lane: 'full' }),
          entry('08:01', 'stage_start', { stage: 'planning', own_agent: true }),
          entry('08:02', 'stage_end', { stage: 'planning', duration_ms: 101000 }),
          entry('08:03', 'stage_start', { stage: 'development' }),
          entry('08:04', 'stage_end', { stage: 'review' }),
          entry('08:05', 'rules_loaded', { count: 20 }),
          entry('08:06', 'table_seated', { picked: 3, standing: 4 }),
          entry('08:07', 'notes_landed', { count: 7, findings: 55 }),
          entry('08:08', 'chief_ruled', { duration_ms: 95000, verdict: 'needs answers' }),
          entry('08:09', 'decisions_opened', { count: 1 }),
          entry('08:10', 'decisions_answered', { count: 2 }),
          entry('08:11', 'spec_frozen', { requirements: 12, criteria: 9 }),
          entry('08:12', 'commit', { sha: 'a1c9e2f', subject: 'stage-agent-start hook' }),
          entry('08:13', 'push', { state: 'pushed', count: 2 }),
          entry('08:14', 'push', { state: 'failed' }),
          entry('08:15', 'pr_opened', { number: NUMBER }),
          entry('08:16', 'ci', { state: 'pass', count: 6 }),
          entry('08:17', 'ci', { state: 'fail' }),
          entry('08:18', 'open', { note: 'reopened via resume' }),
          entry('08:19', 'close', { note: 'abandoned' }),
          entry('08:20', 'something_new'),
        ],
      }),
    );
    expect(view.empty).toBeNull();
    expect([...view.rows].reverse().map((row) => row.text)).toEqual([
      `Change opened: #${ISSUE} seed stage helpers, full lane`,
      'Plan started in its own agent',
      'Plan done in 1m 41s',
      'Build started',
      'Review done',
      'Rules loaded: 20 apply',
      'High Table seated: 3 picked, 4 standing',
      'All 7 notes landed, 55 findings',
      'Chief ruled in 1m 35s: needs answers',
      '1 decision opened for you',
      '2 decisions answered',
      'Spec frozen: 12 requirements, 9 criteria',
      'Commit a1c9e: stage-agent-start hook',
      'Pushed 2 commits',
      'The push failed',
      `${PR} opened`,
      'CI green on all 6 jobs',
      'CI failed',
      'Reopened: reopened via resume',
      'Closed: abandoned',
    ]);
    expect(view.rows.at(-1)!.time).toBe(recordTime(at('08:00')));
    expect(recordTime(at('08:00'))).toMatch(/^[A-Z][a-z]{2} \d{1,2} \d{2}:\d{2}$/);
    const local = new Date(Date.parse(at('08:00')));
    expect(localTime(at('08:00'))).toBe(
      `${String(local.getHours()).padStart(2, '0')}:${String(local.getMinutes()).padStart(2, '0')}`,
    );
  });

  it('says a bare change opened, and waits for the change before it records anything', () => {
    const started = entry('07:59', 'stage_start', { stage: 'planning' });
    expect(
      recordView(
        open({
          timeline: [
            started,
            entry('08:00', 'open'),
            entry('08:01', 'close'),
            entry('08:02', 'chief_ruled'),
          ],
        }),
      ).rows.map((row) => row.text),
    ).toEqual(['Chief ruled', 'Closed', 'Change opened', 'Plan started']);
    expect(
      recordView(open({ timeline: [started, entry('08:00', 'open', { issue: 'ORD-501' })] }))
        .rows[0]!.text,
    ).toBe('Change opened: ORD-501');
    expect(
      recordView(open({ timeline: [started, entry('08:00', 'pr_opened')], ship: PR_OPEN })).rows[0]!
        .text,
    ).toBe(`${PR} opened`);
    expect(recordView(open())).toEqual({ rows: [], empty: RECORD_NOTHING_YET });
    expect(
      recordView(
        parse(snapshot({ route: 'feature-development', timeline: [entry('08:00', 'open')] })),
      ),
    ).toEqual({
      rows: [],
      empty: RECORD_LATER,
    });
  });

  it('draws the total, the estimate, the scope, the stage and High Table meters and what is not counted', () => {
    const view = costView(open({ cost: costRecord(), table: ord501Table('frozen') }))!;
    expect(view.total).toBe('1.3M tokens');
    expect(view.money).toBe('~$4.60 estimate at API prices · 2026-10-19 prices');
    expect(view.note).toContain(
      "Counted from the change's first row to its seal, this change only.",
    );
    expect(view.live).toBeNull();
    expect(view.stages.length).toBeGreaterThan(0);
    expect(Math.max(...view.stages.map((meter) => meter.share))).toBe(1);
    expect(view.stages.every((meter) => meter.share >= 0 && meter.share <= 1)).toBe(true);
    expect(view.table[0]).toMatchObject({ key: 'chief', name: 'Chief architect' });
    expect(view.table.length).toBeGreaterThan(1);
    expect(view.notCounted).toBe(NOT_COUNTED_WORDS);
    const live = costView(open({ cost: costRecord({ live: true, scope: 'whole-session' }) }))!;
    expect(live.live).toBe(COUNTING_WORDS);
    expect(live.note).toContain("Whole session: paqad could not split this session's turns");
    expect(live.table).toEqual([]);
    const unpriced = costView(
      open({ cost: costRecord({ usd: null, unpriced_models: ['claude-future-9'] }) }),
    )!;
    expect(unpriced.money).toBe('No price for claude-future-9');
    expect(costView(open({ cost: costRecord({ usd: null, unpriced_models: [] }) }))!.money).toBe(
      'No money figure',
    );
    const named = costView(
      open({
        cost: costRecord({
          by_stage: [
            {
              stage: 'orchestrator',
              tokens: { input: 0, output: 0, cache_read: 0, cache_write: 0, total: 0 },
              usd: null,
            },
            {
              stage: 'specification',
              tokens: { input: 0, output: 0, cache_read: 0, cache_write: 0, total: 0 },
              usd: 0,
            },
          ],
          by_expert: [],
          chief: null,
        }),
        table: ord501Table('frozen'),
      }),
    )!;
    expect(named.stages.map((meter) => [meter.name, meter.share, meter.right])).toEqual([
      ['Between stages', 0, '0'],
      ['Spec, with the High Table', 0, '0 · $0.00'],
    ]);
    expect(named.table).toEqual([]);
    expect(costView(open())).toBeNull();
  });
});

describe('AC-24: other workflows get the cost-only Ledger', () => {
  it('draws one light and the workflow cost, with no tabs', () => {
    const priced = parse(
      snapshot({
        ...OTHER_WORKFLOW,
        workflow: {
          name: 'project-question',
          started_at: null,
          tokens: 84000,
          usd: 0.05,
          unpriced: [],
        },
      }),
    );
    expect(ledger({ snapshot: priced })).toEqual({
      kind: 'workflow',
      view: {
        light: {
          signal: 'accent',
          title: 'Question',
          why: 'No change in this session, so there is nothing to prove. paqad shows what this workflow cost.',
        },
        total: '84K tokens',
        money: '~$0.05 estimate at API prices',
        note: 'Counted from when this question started in this session. Nothing from other sessions or earlier changes.',
      },
    });
    expect(workflowLedger(parse(OTHER_WORKFLOW), 'project-question')).toMatchObject({
      total: 'counting',
      money: null,
    });
  });
});

describe('the Ledger frame', () => {
  it('reads unreadable, none, workflow or feature, on the shown tab', () => {
    expect(ledger({ snapshot: null, unbound: true })).toMatchObject({
      kind: 'unreadable',
      light: { title: UNREADABLE, why: 'The session id could not be read.' },
    });
    expect(ledger({ snapshot: null })).toEqual({ kind: 'none' });
    const feature = ledger({ tab: 'record', snapshot: open({ table: ord501Table('frozen') }) });
    expect(feature).toMatchObject({
      kind: 'feature',
      shown: 'record',
      subtitle: 'What happened, with proof  ·  ORD-501',
    });
    if (feature.kind !== 'feature') throw new Error('feature Ledger expected');
    expect(feature.table).not.toBeNull();
    expect(ledger()).toMatchObject({ kind: 'feature', shown: 'trust', table: null });
  });

  it('is live only while a seat writes, the chief rules or waits, or a delivery step runs', () => {
    expect(ledgerIsLive(ledger())).toBe(false);
    expect(ledgerIsLive(ledger({ snapshot: open({ table: ord501Table('writing') }) }))).toBe(true);
    expect(ledgerIsLive(ledger({ snapshot: open({ table: ord501Table('chief') }) }))).toBe(true);
    expect(
      ledgerIsLive(ledger({ snapshot: open({ stages: stages({ development: 'running' }) }) })),
    ).toBe(true);
    expect(ledgerIsLive(ledger({ snapshot: parse(OTHER_WORKFLOW) }))).toBe(false);
  });
});

describe('AC-78: a cut last ledger line in the Trust tab', () => {
  it('adds one note beside the gaps, raises no flag and does not fail the latest stage', () => {
    const line = 'The last line of this ledger was cut, so paqad read every line before it.';
    const plain = trustView(open());
    const cut = trustView(open({ ledger_note: line }));
    expect(plain.ledgerNote).toBeNull();
    expect(cut.ledgerNote).toBe(line);
    expect(cut.flags).toEqual(plain.flags);
    expect(cut.gaps).toEqual(plain.gaps);
    expect(cut.stages).toEqual(plain.stages);
  });
});

describe('the run line in the Trust tab', () => {
  const stage = (run: Record<string, unknown> | undefined, state = 'complete') =>
    trustStage({
      stage: 'review',
      words: 'Review',
      state,
      steps: [],
      gates: [],
      ...(run ? { run } : {}),
    } as unknown as Parameters<typeof trustStage>[0]);
  const run = (fields: Record<string, unknown> = {}) => ({
    line: 'review · proven · DONE · 44 turns',
    short_line: 'proven · DONE · 44 turns',
    report: 'DONE',
    recipe: 'proven',
    tone: 'dim',
    runs: 1,
    needs_look: false,
    footnote: null,
    ...fields,
  });

  it('AC-75: splits the line around the report word, for the colour', () => {
    expect(stage(run()).run).toMatchObject({
      before: 'review · proven · ',
      report: 'DONE',
      after: ' · 44 turns',
    });
  });

  it('leaves the stage name to the heading when the line would not fit the docked width', () => {
    const long = 'documentation sync · injected · DONE_WITH_CONCERNS · 17 turns';
    const view = stage(
      run({
        line: long,
        short_line: 'injected · DONE_WITH_CONCERNS · 17 turns',
        report: 'DONE_WITH_CONCERNS',
        tone: 'cau',
      }),
    ).run!;
    expect(view.before).toBe('injected · ');
    expect(view.after).toBe(' · 17 turns');
    expect(view.tone).toBe('cau');
  });

  it('counts runs dim, after the turns', () => {
    expect(stage(run({ runs: 3 })).run?.after).toBe(' · 44 turns  ·  3 runs');
  });

  it('AC-71: reads a done stage whose report is BLOCKED as needing a look, with no green check', () => {
    const view = stage(run({ report: 'BLOCKED', tone: 'fail', needs_look: true }));
    expect(view.word).toBe('Needs a look');
    expect(view.mark).toBeNull();
    expect(view.tone).toBe('cau');
  });

  it('draws no run on a stage with none', () => {
    expect(stage(undefined).run).toBeNull();
  });
});
