import { describe, expect, it } from 'vitest';

import { isChoiceLine } from '@/core/text/choice-line.js';
import { extractChoices, parseChoiceSource } from '@/spec/spec-choices.js';

const ID = 'D-01JAAAAAAAAAAAAAAAAAAAAAAA';

describe('parseChoiceSource', () => {
  it.each([
    [`${ID}, keep-it.`, { kind: 'decision', decision_id: ID, option_key: 'keep-it' }],
    [ID, { kind: 'decision', decision_id: ID, option_key: null }],
    ['request, "no "big" change".', { kind: 'request', quote: 'no "big" change' }],
    ['request, “a curly quote”', { kind: 'request', quote: 'a curly quote' }],
    ['RL-54cd.', { kind: 'rule', rule_id: 'RL-54cd' }],
  ])('reads %s', (text, source) => {
    expect(parseChoiceSource(text)).toEqual(source);
  });

  it.each(['', 'me', 'request', 'request, ""', 'D-12, a', 'RL-zz', 'the owner said so'])(
    'finds no source in %j',
    (text) => {
      expect(parseChoiceSource(text)).toBeNull();
    },
  );
});

describe('extractChoices', () => {
  it('reads one choice per line, in bold, in a list or plain', () => {
    const { listed, none } = extractChoices(
      [
        'The CH-9 mention in a sentence is no choice.',
        '- **CH-1**: Source: words are kept. Source: RL-54cd.',
        'CH-2: No source here.',
        '* CH-3 missing colon',
        'CH-4: Wrong source. Source: request, no quote marks',
      ].join('\r\n'),
    );
    expect(none).toBeNull();
    expect(listed.map((choice) => [choice.choice_id, choice.text, choice.source?.kind])).toEqual([
      ['CH-1', 'Source: words are kept.', 'rule'],
      ['CH-2', 'No source here.', undefined],
      ['CH-3', 'missing colon', undefined],
      ['CH-4', 'Wrong source.', undefined],
    ]);
  });

  it('needs words after "No choices:"', () => {
    expect(extractChoices('No choices:').none).toBeNull();
    expect(extractChoices('**No choices:** only wording changes').none).toBe(
      'only wording changes',
    );
    expect(isChoiceLine('No choices: x')).toBe(true);
    expect(isChoiceLine('- CH-4: y')).toBe(true);
    expect(isChoiceLine('- AC-4: y')).toBe(false);
  });
});
