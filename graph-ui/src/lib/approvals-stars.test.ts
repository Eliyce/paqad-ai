import { describe, expect, it } from 'vitest';

import { compareCell, optionNote, specLineTexts, starLabel, starText } from './approvals-stars';

describe('approvals stars', () => {
  it('draws filled and empty stars and says them in words', () => {
    expect(starText(4)).toBe('\u2605\u2605\u2605\u2605\u2606');
    expect(starText(9)).toBe('\u2605\u2605\u2605\u2605\u2605');
    expect(starLabel(4)).toBe('4 out of 5');
  });

  it('joins the bar note and the weakest point', () => {
    const base = { option_key: 'a', label: 'A', one_line_preview: '', trade_off: '' };
    expect(
      optionNote({
        ...base,
        stars: 3,
        weakest: 'Adds a call',
        recommended_by: null,
        note: 'Below the bar',
      }),
    ).toBe('Below the bar. Adds a call');
    expect(
      optionNote({ ...base, stars: 5, weakest: null, recommended_by: null, note: null }),
    ).toBeNull();
  });

  it('shows the exact spec lines an option removes and writes', () => {
    const option = {
      option_key: 'a',
      label: 'A',
      one_line_preview: '',
      trade_off: '',
      stars: null,
      weakest: null,
      recommended_by: null,
      note: null,
    };
    expect(specLineTexts(option)).toEqual([]);
    expect(
      specLineTexts({
        ...option,
        spec_edits: [{ heading: '## Rules', before: 'FR-1:  a', after: '**FR-1**: b' }],
      }),
    ).toEqual(['Removes from the spec: FR-1:  a', 'Writes into the spec: **FR-1**: b']);
  });

  it('reads one cell of the comparison or says n/a', () => {
    const row = {
      lens: 'Scales',
      cells: [
        { option_key: 'a', score: 5 },
        { option_key: 'b', score: null },
      ],
    };
    expect(compareCell(row, 'a')).toBe('5/5');
    expect(compareCell(row, 'b')).toBe('n/a');
    expect(compareCell(row, 'c')).toBe('n/a');
  });
});
