import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { buildApprovalsFeed } from '@/dashboard/approvals.js';
import {
  createPendingDecision,
  readPendingContractPacket,
  resolvePendingDecision,
} from '@/decisions/authoring.js';
import { buildQuestionBlock } from '@/decisions/earlier-answers.js';
import { overruleDecision } from '@/decisions/overrule.js';
import type { SpecLineWriter } from '@/decisions/spec-line-writer.js';
import { improveDecision } from '@/decisions/scoring/improve.js';
import { rateBrief } from '@/decisions/scoring/rate-brief.js';
import { retryBrief } from '@/decisions/scoring/retry-brief.js';
import { scoreDecision } from '@/decisions/scoring/score-check.js';
import { readSpecEdits } from '@/decisions/spec-edits.js';
import type { SpecEdit } from '@/planning/decision-packet.js';

import { asAgent, option, rateFirst, scoreFile } from './scoring/fixtures.js';

const LINE = '- FR-9: `Drafts` are **kept**  for 30 days <b>or</b> [less](x).';
const KEEP: SpecEdit[] = [
  { heading: '## Functional requirements', before: LINE, after: LINE.replace('30', '60') },
];
const DROP: SpecEdit[] = [{ heading: '## Functional requirements', before: LINE, after: null }];

describe('spec_edits', () => {
  let root: string;
  let id: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'paqad-spec-edits-'));
    mkdirSync(join(root, '.paqad'), { recursive: true });
    writeFileSync(join(root, 'package.json'), '{}\n');
    id = createPendingDecision(root, {
      category: 'architecture-path',
      title: 'How long are drafts kept?',
      context: 'The spec sets a time.',
      options: [
        { option_key: 'keep', label: 'Keep 60 days', spec_edits: KEEP },
        { option_key: 'drop', label: 'Say nothing', spec_edits: DROP },
      ],
      scored: true,
    }).id;
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  const low = { 1: { answers: ['yes', 'yes', 'no', 'no', 'no'] as const } };
  const editsOf = (options: { option_key: string; spec_edits?: SpecEdit[] }[], key: string) =>
    options.find((entry) => entry.option_key === key)?.spec_edits;
  const packet = () => readPendingContractPacket(root, id)!;

  it('AC-55: the lines stay letter for letter the same on the whole way', () => {
    expect(editsOf(rateBrief(root, id).options, 'keep')).toEqual(KEEP);
    rateFirst(root, id, scoreFile(option('keep', low as never), option('drop')));
    expect(editsOf(packet().options, 'keep')).toEqual(KEEP);
    expect(editsOf(retryBrief(root, id).spec_edits!, 'drop')).toEqual(DROP);

    const longer = KEEP.map((edit) => ({ ...edit, after: LINE.replace('30', '90') }));
    asAgent(root, 'improver-1', () =>
      improveDecision(root, id, {
        options: [{ option_key: 'keep', label: 'Keep 60 days', spec_edits: longer }],
      }),
    );
    expect(packet().improvement?.status).toBe('waiting');
    expect(editsOf(rateBrief(root, id).options, 'keep')).toEqual(longer);
    asAgent(root, 'rater-1', () =>
      scoreDecision(root, id, scoreFile(option('keep'), option('drop'))),
    );
    expect(packet().retries?.rounds.at(-1)?.changed).toHaveProperty('keep');
    expect(editsOf(packet().options, 'keep')).toEqual(longer);
    expect(editsOf(buildQuestionBlock(id, packet()).options, 'keep')).toEqual(longer);
    const pause = buildApprovalsFeed(root).pauses.find((item) => item.id === id) as never as {
      options: { option_key: string; spec_edits?: SpecEdit[] }[];
    };
    expect(editsOf(pause.options, 'drop')).toEqual(DROP);
  });

  it('AC-55: a changed option has to give its lines again', () => {
    rateFirst(root, id, scoreFile(option('keep', low as never), option('drop')));
    const change = (extra: object) => () =>
      improveDecision(root, id, {
        options: [{ option_key: 'keep', label: 'Keep 90 days', ...extra }],
      });
    expect(change({})).toThrow(/give its spec_edits/);
    expect(change({ spec_edits: 'text' })).toThrow(/spec_edits must be a list/);
    expect(change({ spec_edits: KEEP })).not.toThrow();
  });

  it('AC-55: an overruled answer keeps them', () => {
    const { id: open } = createPendingDecision(root, {
      category: 'architecture-path',
      title: 'Which colour has the button?',
      context: 'The spec names a colour.',
      options: [
        { option_key: 'keep', label: 'Blue', spec_edits: KEEP },
        { option_key: 'drop', label: 'Any', spec_edits: DROP },
      ],
    });
    const specLines: SpecLineWriter = (_change, save) => save();
    resolvePendingDecision(root, open, 'keep', '', {
      decidedBy: { kind: 'ai', agent: 'paqad-auto' },
      specLines,
    });
    const { path } = overruleDecision(root, open, 'drop', '', undefined, specLines);
    const next = JSON.parse(readFileSync(path, 'utf8')) as { options: never[] };
    expect(editsOf(next.options, 'keep')).toEqual(KEEP);
    expect(editsOf(next.options, 'drop')).toEqual(DROP);
  });

  it.each([
    ['a hidden character', { after: 'FR-1: a\u200bb' }],
    ['a bidi character', { after: 'FR-1: a\u202eb' }],
    ['a soft hyphen', { before: 'FR-1: a\u00adb' }],
    ['two lines', { after: 'FR-1: a\nFR-2: b' }],
    ['a choice line', { after: '- CH-4: a. Source: RL-54cd.' }],
    ['a no-choice line', { after: 'No choices: none' }],
    ['front matter', { after: '---' }],
    ['a heading', { after: '## Extra' }],
    ['an empty line', { after: '  ' }],
    ['no line at all', {}],
    ['a wrong heading', { heading: 'Invariants', after: 'INV-1: a' }],
    ['a hidden heading', { heading: '## In\u200bvariants', after: 'INV-1: a' }],
    ['a number', { after: 7 }],
  ])('AC-54: refuses %s', (_name, edit) => {
    expect(() => readSpecEdits('spec_edits', [{ heading: '## Rules', ...edit }])).toThrow(
      /^spec_edits\[0\]/,
    );
  });

  it('AC-54: takes a changed indentation as a change, and the same text as none', () => {
    const edit = (after: string) => [{ heading: '## Rules', before: '- FR-1: a', after }];
    expect(readSpecEdits('x', edit('  - FR-1: a'))).toEqual(edit('  - FR-1: a'));
    for (const same of ['- FR-1: a', '- FR-1: a  ']) {
      expect(() => readSpecEdits('x', edit(same))).toThrow('x[0] changes nothing.');
    }
  });

  it('AC-54: accepts an added, a changed and a removed line', () => {
    expect(readSpecEdits('x', [...KEEP, ...DROP])).toEqual([...KEEP, ...DROP]);
    expect(readSpecEdits('x', [{ heading: '## New', after: 'FR-10: a' }])).toEqual([
      { heading: '## New', before: null, after: 'FR-10: a' },
    ]);
    expect(() => readSpecEdits('x', {})).toThrow('x must be a list.');
  });
});
