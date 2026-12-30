import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { readContractDecisions } from '@/decisions/authoring.js';
import { mintQuestionPackets, questionToken } from '@/spec-pipeline/question-packets.js';
import type { PipelineQuestion } from '@/spec-pipeline/types.js';

const QUESTION: PipelineQuestion = {
  business_text: 'Should exports include archived orders?',
  why_it_matters: 'It changes which rows appear in the file.',
  options: ['Include archived orders', 'Leave them out'],
  grounded_in: null,
};

describe('AC-6 the Chief gap and spec questions arrive as rated packets', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'paqad-question-packets-'));
  });

  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('opens one pending packet per question with options, asking for its rating', () => {
    const minted = mintQuestionPackets(root, [QUESTION], 'my-change-01ABC', 'gap-question');
    expect(minted).toHaveLength(1);
    const [{ packet, status }] = readContractDecisions(root);
    expect(status).toBe('pending');
    expect(packet.title).toBe(QUESTION.business_text);
    expect(packet.origin).toBe('gap-question');
    expect(packet.score_check?.status).toBe('required');
    expect(packet.recommendation).toBeNull();
    expect(packet.options.map((option) => option.label)).toEqual(QUESTION.options);
    expect(packet.context).toContain(questionToken(QUESTION));
  });

  it('opens the same question once, and skips one with fewer than two options', () => {
    mintQuestionPackets(root, [QUESTION], 'my-change-01ABC');
    expect(mintQuestionPackets(root, [QUESTION], 'my-change-01ABC')).toEqual([]);
    const free: PipelineQuestion = { ...QUESTION, business_text: 'Free text?', options: [] };
    expect(mintQuestionPackets(root, [free], 'my-change-01ABC')).toEqual([]);
    expect(readContractDecisions(root)).toHaveLength(1);
  });

  it('keeps option keys apart when two labels read the same', () => {
    mintQuestionPackets(
      root,
      [{ ...QUESTION, options: ['Keep it', 'keep it!', 'Drop it'] }],
      'my-change-01ABC',
    );
    const keys = readContractDecisions(root)[0].packet.options.map((o) => o.option_key);
    expect(new Set(keys).size).toBe(3);
  });
});
