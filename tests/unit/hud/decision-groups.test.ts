import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Ajv } from 'ajv';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { resolvePauseDecision } from '@/dashboard/approvals.js';
import {
  createPendingDecision,
  readPendingContractPacket,
  resolvePendingDecision,
  writePendingContractPacket,
} from '@/decisions/authoring.js';
import { adjudicate } from '@/decisions/scoring/adjudicate.js';
import { takeAutoPick } from '@/decisions/scoring/auto-pick.js';
import { recordAutoAtStart } from '@/decisions/scoring/auto.js';
import { improveDecision } from '@/decisions/scoring/improve.js';
import { decisionRoad } from '@/decisions/scoring/road.js';
import { featureChangeKey, featureFilePath } from '@/feature-evidence/paths.js';
import { openFeatureChange } from '@/feature-evidence/stage-ledger.js';
import { buildHudSnapshot } from '@/hud/snapshot.js';
import { writeWorkflowState } from '@/pipeline/workflow-state.js';
import { persistLedgerSessionId } from '@/rag-ledger/session.js';
import { writeChoiceRecord, type FoundChoice } from '@/spec/choice-record.js';

import { searchFacts } from '../../shared/choice-list.js';
import {
  asAgent,
  improveThenRate,
  improvementFor,
  option,
  rateFirst,
  scoreFile,
} from '../decisions/scoring/fixtures.js';

const SES = 'ses-decision-groups';
const WEAK = {
  5: { answers: ['no', 'no', 'yes', 'yes', 'yes'] as const, short: 'Adds a model call' },
};
const NO_FLIPS = { adjudicator: { agent: 'paqad-adjudicator' }, flips: [] };
const SCHEMA = 'runtime/schemas/read-surface/hud-snapshot.schema.json';

describe('the snapshot puts each choice of a change in exactly one group', () => {
  let root: string;
  let dir: string;
  let change: string;

  function setAuto(on: boolean): void {
    writeFileSync(join(root, '.paqad/configs/decisions.yaml'), `schema_version: 1\nauto: ${on}\n`);
  }

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'paqad-groups-'));
    mkdirSync(join(root, '.paqad/configs'), { recursive: true });
    writeFileSync(join(root, 'package.json'), '{\n  "name": "x"\n}\n');
    setAuto(true);
    dir = openFeatureChange(root, SES, { adapter: 'claude-code', title: 'groups', lane: 'full' });
    persistLedgerSessionId(root, SES);
    writeWorkflowState(root, SES, {
      active: { workflow: 'feature-development', lane: 'full', reason: 'a full change' },
      paused: [],
    });
    change = featureChangeKey(dir);
    recordAutoAtStart(root, change);
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
    delete process.env.SE_AGENT_ID;
  });

  const open = (title: string, extra: Record<string, unknown> = {}) =>
    createPendingDecision(root, {
      category: 'architecture-path',
      title,
      context: 'Two places fit.',
      options: [
        { option_key: 'inline', label: 'In the route file' },
        { option_key: 'ledger', label: 'In the map file' },
      ],
      change,
      scored: true,
      askAnyway: true,
      ...extra,
    }).id;
  const weak = () => scoreFile(option('inline', WEAK as never), option('ledger', WEAK as never));
  const strong = () => scoreFile(option('inline'), option('ledger'));
  const decisions = () => buildHudSnapshot(root, SES).decisions;
  const write = (key: 'plan' | 'specification', body: unknown) =>
    writeFileSync(join(root, featureFilePath(dir, key)), JSON.stringify(body));
  const found = (extra: Partial<FoundChoice>): FoundChoice => ({
    heading: '## Functional requirements',
    line: '- FR-2: A draft is deleted after 30 days.',
    question: 'How long are drafts kept?',
    options: [],
    decision_id: null,
    waits_for: null,
    ...extra,
  });
  const record = (...list: FoundChoice[]) =>
    writeChoiceRecord(root, dir, { ...searchFacts().record!, found: list });

  const stepOf = (id: string) => {
    const row = decisions().rating!.find((entry) => entry.id === id);
    const packet = readPendingContractPacket(root, id)!;
    expect(row?.step).toBe(decisionRoad(root, packet).step);
    expect(decisions().pending.map((entry) => entry.id)).not.toContain(id);
    return [row?.step, row?.retry];
  };

  it('AC-66, AC-10: a question with steps left is being rated, at the step the road names', () => {
    const id = open('Where do stops live?');
    writePendingContractPacket(root, {
      ...readPendingContractPacket(root, id)!,
      earlier_check: { status: 'required' } as never,
    });
    expect(stepOf(id)).toEqual(['earlier-answers', null]);
    const packet = readPendingContractPacket(root, id)!;
    delete packet.earlier_check;
    writePendingContractPacket(root, packet);
    expect(stepOf(id)).toEqual(['assessor', null]);
    rateFirst(root, id, weak());
    expect(stepOf(id)).toEqual(['improver', 1]);
    asAgent(root, 'improver-1', () =>
      improveDecision(root, id, improvementFor(root, id, strong(), 'one')),
    );
    expect(stepOf(id)).toEqual(['assessor', null]);
    rmSync(join(root, '.paqad/decisions'), { recursive: true });

    const ready = open('Where do maps live?');
    rateFirst(root, ready, strong());
    expect(stepOf(ready)).toEqual(['adjudicator', null]);
    asAgent(root, 'judge', () => adjudicate(root, ready, NO_FLIPS));
    expect(stepOf(ready)).toEqual(['auto', null]);
    takeAutoPick(root, ready);
    expect(decisions()).toMatchObject({ rating: [], pending: [], resolved: 1 });
    expect(decisions().resolved_rows[0]).toMatchObject({ id: ready, who: 'ai', lowest: 5 });
  });

  it('AC-67: a question at the end of its road waits, with the reason auto did not take it', () => {
    const id = open('Where do stops live?');
    rateFirst(root, id, weak());
    for (const round of ['one', 'two', 'three']) improveThenRate(root, id, weak(), round);
    expect(decisions().rating).toEqual([]);
    expect(decisions().pending).toEqual([
      expect.objectContaining({
        id,
        waits: 'below_bar',
        waits_reason: expect.stringContaining('No retry is left, so a person answers.'),
      }),
    ]);
    setAuto(false);
    expect(decisions().pending[0]).not.toHaveProperty('waits_reason');
  });

  it('AC-67: a file that cannot be read or rated waits for the person', () => {
    const id = open('Where do stops live?');
    const packet = readPendingContractPacket(root, id)!;
    writePendingContractPacket(root, {
      ...packet,
      score_check: { ...packet.score_check!, status: 'done', not_rated: 'two refused files' },
    });
    writeFileSync(join(root, '.paqad/decisions/pending/D-BROKEN.json'), '{ not json');
    writeFileSync(
      join(root, '.paqad/decisions/pending/D-ODD.json'),
      JSON.stringify({ id: 'D-ODD', change, title: 'Odd?', scores: 7, retries: null, options: 3 }),
    );
    expect(
      decisions()
        .pending.map((entry) => entry.id)
        .sort(),
    ).toEqual([id, 'D-BROKEN', 'D-ODD'].sort());
    expect(decisions().rating).toEqual([]);
  });

  it('AC-72: with auto off a question is still only being rated until its road is done', () => {
    setAuto(false);
    const id = open('Where do stops live?');
    expect(decisions().rating!.map((entry) => entry.id)).toEqual([id]);
    expect(buildHudSnapshot(root, SES).headline.tone).not.toBe('needs-you');
    rateFirst(root, id, strong());
    expect(decisions().pending.map((entry) => entry.id)).toEqual([id]);
    expect(buildHudSnapshot(root, SES).headline).toMatchObject({ row: 6, tone: 'needs-you' });
  });

  it('AC-65, AC-59: a choice with no decision names its place and next step, and moves once it has one', () => {
    const first = open('How long are drafts kept?');
    const sentence = 'Bus stops   go in the\nroute file';
    write('plan', { decisions: [sentence, sentence, first] });
    record(
      found({ decision_id: first }),
      found({ question: 'Who may delete a draft?', waits_for: first }),
      found({ question: 'Closed by an answer', settled: true }),
    );
    const rows = decisions().not_recorded!;
    expect(rows.map(({ key, text, place }) => [key, text, place])).toEqual([
      ['plan-1', 'Bus stops go in the route file', 'The plan'],
      ['plan-2', 'Bus stops go in the route file', 'The plan'],
      ['search-2', 'Who may delete a draft?', 'The spec, under "Functional requirements"'],
    ]);
    expect(rows[0]!.next).toContain('paqad-ai decision create');
    expect(rows[2]!.next).toContain(`It waits for ${first}`);

    const second = open('Who may delete a draft?');
    write('plan', { decisions: [first] });
    record(found({ decision_id: first }), found({ decision_id: second }));
    expect(decisions().not_recorded).toEqual([]);
    expect(decisions().rating!.map((entry) => entry.id)).toEqual([first, second]);
  });

  it('AC-65: a found choice whose decision file is gone, and odd plan entries, still show', () => {
    const gone = 'D-01MB8AYYB9GSHNEMSDPKVEWMXC';
    write('plan', { decisions: [gone, { question: 'Which colour?', options: ['a', 'b'] }, 7] });
    record(found({ heading: '', decision_id: gone }));
    expect(decisions().not_recorded!.map((row) => [row.text, row.place])).toEqual([
      [`${gone}: there is no such decision`, 'The plan'],
      ['Which colour?', 'The plan'],
      ['A choice with no words', 'The plan'],
      ['How long are drafts kept?', 'The spec'],
    ]);
    expect(decisions().not_recorded![3]!.next).toContain('paqad-ai spec choices brief');
    write('plan', { decisions: 'none' });
    expect(decisions().not_recorded).toHaveLength(1);
    writeFileSync(join(root, featureFilePath(dir, 'plan')), '{ not json');
    expect(decisions().not_recorded).toHaveLength(1);
  });

  it('AC-76: an old plan shows its sentence as not recorded and its id as the decision', () => {
    const id = open('Where do stops live?', { scored: false });
    resolvePendingDecision(root, id, 'inline', 'It is simple');
    const file = join(root, '.paqad/decisions/resolved', `${id}.json`);
    const old = JSON.parse(readFileSync(file, 'utf8'));
    delete old.change;
    writeFileSync(file, JSON.stringify(old));
    write('plan', { decisions: ['Stops go in the route file', id] });
    write('specification', { frozen: { frozen_at: 'x' }, acceptance_criteria: [], invariants: [] });
    const plan = readFileSync(join(root, featureFilePath(dir, 'plan')), 'utf8');

    const snapshot = buildHudSnapshot(root, SES);
    expect(snapshot.decisions.not_recorded).toEqual([
      { key: 'plan-1', text: 'Stops go in the route file', place: 'The plan', next: null },
    ]);
    expect(snapshot.decisions.resolved_rows.map((row) => row.id)).toEqual([id]);
    expect(snapshot.decisions.pending).toEqual([]);
    expect(snapshot.headline.tone).not.toBe('needs-you');
    expect(readFileSync(join(root, featureFilePath(dir, 'plan')), 'utf8')).toBe(plan);
  });

  it('AC-68: an answer taken from another change or a standing answer is an earlier answer', () => {
    const other = open('Where do stops live?', { scored: false, change: 'another-change' });
    resolvePendingDecision(root, other, 'inline', 'It is simple');
    expect(decisions().resolved_rows).toEqual([]);
    write('specification', {
      choices: {
        none: null,
        listed: [
          {
            choice_id: 'CH-1',
            text: 'Stops',
            source: { kind: 'decision', decision_id: other, option_key: 'inline' },
          },
          { choice_id: 'CH-2', text: 'Names', source: { kind: 'request', quote: 'names' } },
        ],
      },
    });
    expect(decisions().resolved_rows).toEqual([
      expect.objectContaining({ id: other, who: 'earlier', chosen: 'In the route file' }),
    ]);

    writeFileSync(
      join(root, '.paqad/decisions/resolved/D-STANDING.json'),
      JSON.stringify({ id: 'D-STANDING', change, chosen: 'a', responded_by: 'standing-answer' }),
    );
    expect(decisions().resolved_rows.find((row) => row.id === 'D-STANDING')?.who).toBe('earlier');
  });

  it('AC-15: only an early answer outside Approvals is marked, and its reason is not in the snapshot', () => {
    const typed = open('Where do stops live?');
    resolvePendingDecision(root, typed, 'inline', '', { early: 'the kingfisher cannot wait' });
    const pressed = open('Where do maps live?');
    resolvePauseDecision(root, { decisionId: pressed, chosenOptionKey: 'inline' });
    const rows = decisions().resolved_rows;
    expect(rows.find((row) => row.id === typed)).toMatchObject({
      who: 'human',
      early_unproven: true,
    });
    expect(rows.find((row) => row.id === pressed)).not.toHaveProperty('early_unproven');
    expect(JSON.stringify(buildHudSnapshot(root, SES))).not.toContain('kingfisher');
  });

  it('AC-64: an open question of another change that the plan names is in one group here', () => {
    const other = open('Where do stops live?', { change: 'another-change' });
    expect(decisions()).toMatchObject({ rating: [], pending: [], elsewhere: 1 });
    write('plan', { decisions: [other] });
    expect(decisions()).toMatchObject({ pending: [], not_recorded: [], elsewhere: 0 });
    expect(decisions().rating!.map((row) => row.id)).toEqual([other]);
  });

  it('AC-64: a choice the spec lists with no source or a lost decision is not recorded', () => {
    const gone = 'D-01MB8AYYB9GSHNEMSDPKVEWMXC';
    write('specification', {
      choices: {
        none: null,
        listed: [
          { choice_id: 'CH-1', text: 'Stops go in the map', source: null },
          {
            choice_id: 'CH-2',
            text: 'Names are short',
            source: { kind: 'decision', decision_id: gone, option_key: 'a' },
          },
          { choice_id: 'CH-3', text: 'Plain words', source: { kind: 'request', quote: 'plain' } },
        ],
      },
    });
    expect(decisions().not_recorded!.map((row) => [row.key, row.text, row.place])).toEqual([
      ['spec-CH-1', 'Stops go in the map', 'The spec'],
      ['spec-CH-2', 'Names are short', 'The spec'],
    ]);
    write('plan', { decisions: [gone] });
    expect(decisions().not_recorded!.map((row) => row.key)).toEqual(['plan-1', 'spec-CH-1']);
  });

  it('AC-69: the snapshot says when the spec made no choice', () => {
    expect(decisions()).not.toHaveProperty('no_choices');
    write('specification', { choices: { none: 'the request settles everything', listed: [] } });
    expect(decisions().no_choices).toBe(true);
  });

  it('AC-77: the published schema accepts a snapshot with the new lists and one without them', () => {
    const validate = new Ajv({ allowUnionTypes: true, strict: false }).compile(
      JSON.parse(readFileSync(SCHEMA, 'utf8')),
    );
    open('Where do stops live?');
    write('plan', { decisions: ['A sentence'] });
    const snapshot = buildHudSnapshot(root, SES);
    expect(snapshot.decisions.rating).toHaveLength(1);
    expect(validate(snapshot), JSON.stringify(validate.errors)).toBe(true);
    delete snapshot.decisions.rating;
    delete snapshot.decisions.not_recorded;
    expect(validate(snapshot)).toBe(true);
  });
});
