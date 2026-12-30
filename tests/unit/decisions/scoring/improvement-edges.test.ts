import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  createPendingDecision,
  readPendingContractPacket,
  writePendingContractPacket,
} from '@/decisions/authoring.js';
import { resultingOptions } from '@/decisions/scoring/improvement.js';
import { retryBrief } from '@/decisions/scoring/retry-brief.js';

import { option, rateFirst, scoreFile } from './fixtures.js';

const WEAK = {
  5: { answers: ['no', 'no', 'yes', 'yes', 'yes'] as const, short: 'Adds a model call' },
};

describe('AC-7 AC-8 the options after an improvement and the improver brief', () => {
  it('keeps what the improvement leaves alone, and reads the label and text the way a person would', () => {
    const options = [
      { option_key: 'a', label: 'A', one_line_preview: 'Keeps one copy' },
      { option_key: 'b', label: 'B' },
      { option_key: 'c', label: 'C', one_line_preview: 'Old text' },
      { option_key: 'd', label: 'D' },
    ];
    const none = resultingOptions(options, undefined);
    expect(none.map((entry) => [entry.option_key, entry.description, entry.changed])).toEqual([
      ['a', 'Keeps one copy', false],
      ['b', undefined, false],
      ['c', 'Old text', false],
      ['d', undefined, false],
    ]);
    const result = resultingOptions(options, {
      status: 'waiting',
      at: 'now',
      options: [
        { option_key: 'a', label: ' a ', description: 'keeps   one copy', changed: 'note only' },
        { option_key: 'c', label: 'C', description: 'New text', changed: 'reworded' },
        { option_key: 'e', label: 'E' },
        { option_key: 'f', label: 'F', description: 'Brand new', changed: 'added' },
      ],
      replaced: [{ option_key: 'd', why: 'dropped' }],
    });
    const byKey = Object.fromEntries(result.map((entry) => [entry.option_key, entry]));
    expect(Object.keys(byKey)).toEqual(['a', 'b', 'c', 'e', 'f']);
    expect(byKey.a).toMatchObject({
      changed: false,
      description: 'keeps   one copy',
      note: 'note only',
    });
    expect(byKey.b).toMatchObject({ changed: false });
    expect(byKey.c).toMatchObject({ changed: true, description: 'New text', note: 'reworded' });
    expect(byKey.e).toMatchObject({ changed: true });
    expect(byKey.e.description).toBeUndefined();
    expect(byKey.e.note).toBeUndefined();
    expect(byKey.f).toMatchObject({ changed: true, description: 'Brand new', note: 'added' });
  });

  describe('the improver brief', () => {
    let root: string;

    beforeEach(() => {
      root = mkdtempSync(join(tmpdir(), 'paqad-improver-brief-'));
      mkdirSync(join(root, '.paqad/configs'), { recursive: true });
      writeFileSync(join(root, 'package.json'), '{\n  "name": "x"\n}\n');
    });

    afterEach(() => {
      rmSync(root, { recursive: true, force: true });
    });

    it('prints an empty history and replaced list for a packet with no retry record', () => {
      const id = createPendingDecision(root, {
        category: 'architecture-path',
        title: 'Where do results live brief a?',
        context: 'Pick where review results are kept.',
        options: [
          { option_key: 'inline', label: 'In the review file' },
          { option_key: 'ledger', label: 'In the ledger' },
        ],
        change: 'change-brief',
        scored: true,
      }).id;
      rateFirst(root, id, scoreFile(option('inline', WEAK as never), option('ledger')));
      const packet = readPendingContractPacket(root, id)!;
      delete (packet as { retries?: unknown }).retries;
      writePendingContractPacket(root, packet);
      const brief = retryBrief(root, id);
      expect(brief.history).toEqual([]);
      expect(brief.replaced).toEqual([]);
      expect(brief.retry_number).toBe(1);
      expect(brief.below_the_bar).toEqual(['inline']);
    });
  });
});
