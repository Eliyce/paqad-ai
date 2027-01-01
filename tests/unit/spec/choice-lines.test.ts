import { describe, expect, it } from 'vitest';

import type { SpecChoices } from '@/core/types/feature-spec.js';
import { choiceLines } from '@/spec/choice-lines.js';
import { sharedSpecLine } from '@/spec/request-words.js';
import { frozenChoices } from '@/spec/search-blockers.js';

import { searchFacts } from '../../shared/choice-list.js';

const LISTED: SpecChoices['listed'] = [
  {
    choice_id: 'CH-1',
    text: 'Small files stay.',
    source: { kind: 'request', quote: 'keep small files' },
  },
  {
    choice_id: 'CH-2',
    text: 'Kept in a file.',
    source: { kind: 'decision', decision_id: 'D-1', option_key: 'file' },
  },
  { choice_id: 'CH-3', text: 'Words are plain.', source: { kind: 'rule', rule_id: 'RL-12' } },
];

function frozen(separate: boolean): SpecChoices {
  const record = searchFacts().record!;
  return frozenChoices(
    { none: null, listed: LISTED },
    {
      ...record,
      runs: [{ ...record.runs[0]!, separate, writer_known: !separate }],
      quotes: { 'CH-1': { verdict: 'yes', spec_words: 'x' } } as never,
      decisions: { 'D-1': { verdict: 'same', spec_words: 'x' } } as never,
      added: [
        { heading: '## More', text: '- FR-9: A new line. ' },
        { heading: '## Choices', text: '- CH-4: Old ones too. Source: request, "keep old files".' },
      ],
      read_as_settled: [{ text: 'Names are short', why: 'Nobody said so' }],
    },
    {
      first: 'Show a list.',
      additions: [
        { text: 'Also keep small files.', at: '2026-12-03T10:00:00.000Z', agent_id: 'agent-7' },
      ],
    },
    'alice',
  );
}

describe('the choices of a frozen spec in words', () => {
  it('AC-33, AC-62: each choice shows its source, quote, verdict and later addition', () => {
    expect(choiceLines(frozen(true), { local: true })).toEqual([
      'CH-1: Small files stay. Source: request, "keep small files". Search verdict: yes. Quotes words added to the request on 2026-12-03 by agent-7.',
      'CH-2: Kept in a file. Source: D-1, file. Search verdict: same.',
      'CH-3: Words are plain. Source: RL-12.',
      'Search: a separate agent searched the spec for choices nobody decided.',
      'The agent that wrote the spec had no id.',
      'Added after the full search: - FR-9: A new line.',
      'Added after the full search: - CH-4: Old ones too. Source: request, "keep old files".',
      'Read as settled: Names are short (Nobody said so)',
    ]);
  });

  it.each([
    ['fast. Delete old', '2026-12-03'],
    ['recipes. Show', '2026-12-04'],
    ['it fast. Delete old recipes. Show', '2026-12-04'],
    ['Keep it fast', undefined],
  ])('AC-33: the quote "%s" is marked with the newest addition it touches', (quote, day) => {
    const addition = (text: string, date: string) => ({
      text,
      at: `${date}T10:00:00.000Z`,
      agent_id: null,
    });
    const choices = frozenChoices(
      {
        none: null,
        listed: [{ choice_id: 'CH-1', text: 'Old ones go.', source: { kind: 'request', quote } }],
      },
      searchFacts().record!,
      {
        first: 'Keep it fast.\n\n',
        additions: [
          addition('Delete old recipes.\n\n', '2026-12-03'),
          addition('Show the newest.\n', '2026-12-04'),
        ],
      },
      'alice',
    );
    expect(choices.listed[0]!.added_later?.at.slice(0, 10)).toBe(day);
  });

  it('AC-62: says who confirmed a search that was not separate', () => {
    expect(choiceLines(frozen(false), { local: true })).toContain(
      'Search: not separate, the spec writer searched. Confirmed by alice.',
    );
  });

  it('AC-83: text for a tracked file holds no request quote and no search result', () => {
    const text = choiceLines(frozen(true), { local: false }).join('\n');
    expect(text).not.toContain('keep small files');
    expect(text).not.toContain('keep old files');
    expect(text).not.toContain('Names are short');
    expect(text).not.toContain('Search verdict');
    expect(text).toContain('Added after the full search: 2 (listed in the local record)');
    expect(text).toContain('Read as settled: 1 (listed in the local record)');
    expect(text).toContain('Quotes words added to the request on 2026-12-03');
  });

  it('AC-62, AC-83: a shared file lists a choice without the request words it repeats', () => {
    const listed: SpecChoices['listed'] = [
      ['CH-1', 'A draft has a title.', 'A draft has a title'],
      ['CH-2', 'Show the List  of Drafts first.', 'list of drafts'],
      ['CH-3', 'The button is blue.', 'blue'],
      ['CH-4', 'Gone after 30 days.', '30 days'],
    ].map(([id, text, quote]) => ({
      choice_id: id!,
      text: text!,
      source: { kind: 'request', quote: quote! },
    }));
    expect(choiceLines({ none: null, listed }, { local: false })).toEqual([
      'CH-1: [request words]. Source: request.',
      'CH-2: Show the [request words] first. Source: request.',
      'CH-3: The button is blue. Source: request.',
      'CH-4: Gone after 30 days. Source: request.',
    ]);
    expect(choiceLines({ none: null, listed }, { local: true })[0]).toContain(
      'CH-1: A draft has a title. Source: request, "A draft has a title"',
    );
  });

  it('AC-62, AC-83: a shared file hides the longest quote, whatever the order of the list', () => {
    const long = 'the saved drafts stay visible to Example Person';
    const listed: SpecChoices['listed'] = ['saved drafts', long].map((quote, index) => ({
      choice_id: `CH-${index + 1}`,
      text: `So ${long}.`,
      source: { kind: 'request', quote },
    }));
    for (const order of [listed, [...listed].reverse()]) {
      for (const line of choiceLines({ none: null, listed: order }, { local: false })) {
        expect(line).toMatch(/^CH-\d: So \[request words\]\. Source: request\.$/u);
      }
    }
  });

  it('AC-62, AC-83: shows the "No choices:" line, and nothing for an older spec', () => {
    const none = { none: 'the request says it all.', listed: [] };
    const shared = 'No choices. The reason is in the local record.';
    expect(choiceLines(none, { local: false })).toEqual([shared]);
    expect(sharedSpecLine('- No choices: the request says it all.')).toBe(shared);
    expect(choiceLines(none, { local: true })).toEqual(['No choices: the request says it all.']);
    expect(choiceLines(undefined, { local: true })).toEqual([]);
  });
});
