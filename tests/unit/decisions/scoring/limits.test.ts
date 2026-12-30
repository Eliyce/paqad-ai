import { describe, expect, it } from 'vitest';

import {
  OPTION_NAME_MAX,
  QUESTION_MAX,
  STAR_LINE_TEXT_MAX,
  assertShownTextFits,
  assertWithin,
  lengthOf,
  starLine,
  starsText,
} from '@/decisions/scoring/limits.js';

describe('AC-11 shown text stays within its limits', () => {
  it('sets the limits the design names', () => {
    expect([QUESTION_MAX, OPTION_NAME_MAX, STAR_LINE_TEXT_MAX]).toEqual([70, 40, 60]);
  });

  it('accepts text exactly at the limit and refuses one character over, naming the field', () => {
    expect(() => assertShownTextFits('q'.repeat(70), [])).not.toThrow();
    expect(() => assertShownTextFits('q'.repeat(71), [])).toThrow(
      'question is 71 characters. The limit is 70.',
    );
    expect(() => assertShownTextFits('Short?', [{ name: 'n'.repeat(41), line: 'ok' }])).toThrow(
      'options[0].name is 41 characters. The limit is 40.',
    );
    expect(() =>
      assertShownTextFits('Short?', [
        { name: 'fine', line: 'ok' },
        { name: 'fine', line: 'l'.repeat(61) },
      ]),
    ).toThrow('options[1].line is 61 characters. The limit is 60.');
  });

  it('counts characters, not bytes', () => {
    expect(lengthOf('\u00e9\u00e9')).toBe(2);
    expect(() => assertWithin('name', '\u2605'.repeat(40), 40)).not.toThrow();
  });

  it('draws five text stars, filled then empty', () => {
    expect(starsText(4)).toBe('\u2605\u2605\u2605\u2605\u2606');
    expect(starsText(0)).toBe('\u2606\u2606\u2606\u2606\u2606');
    expect(starsText(9)).toBe('\u2605\u2605\u2605\u2605\u2605');
    expect(starLine(3, 'Slower to open')).toBe('\u2605\u2605\u2605\u2606\u2606 Slower to open');
  });
});
