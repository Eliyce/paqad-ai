import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { assertMarkedAsAi } from '@/decisions/ai-answer.js';
import { createPendingDecision, resolvePendingDecision } from '@/decisions/authoring.js';
import { overruleDecision, overruledBy, reviewOf } from '@/decisions/overrule.js';

const TITLES = [
  'Should exports include archived orders in the nightly file?',
  'Which colour should the dashboard header use for warnings?',
  'Where should the retry counter be stored between runs?',
  'How long should a lock file stay before it is stale?',
];

describe('AC-23 an overrule is refused unless it really overrules an AI answer', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'paqad-overrule-edges-'));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
    delete process.env.SE_AGENT_ID;
  });

  let counter = 0;

  function answered(by: 'ai' | 'human', change: string | undefined = 'chg-edges'): string {
    counter += 1;
    const { id } = createPendingDecision(root, {
      category: 'intake.requirement',
      title: TITLES[counter - 1],
      context: 'It changes which rows appear.',
      options: [
        { option_key: 'include', label: 'Include archived orders' },
        { option_key: 'exclude', label: 'Exclude archived orders' },
      ],
      ...(change ? { change } : {}),
    });
    resolvePendingDecision(root, id, 'include', 'because', {
      decidedBy: by === 'ai' ? { kind: 'ai', agent: 'paqad-auto' } : { kind: 'human' },
    });
    return id;
  }

  it('refuses a question not answered, a person answer, a wrong option and the same option', () => {
    expect(() => overruleDecision(root, 'D-01J0000000000000000000000Z', 'a', 'x')).toThrow(
      /not answered/,
    );
    expect(() => overruleDecision(root, answered('human'), 'exclude', 'x')).toThrow(
      /answered by a person/,
    );
    const id = answered('ai');
    expect(() => overruleDecision(root, id, 'zzz', 'x')).toThrow(/not one of/);
    expect(() => overruleDecision(root, id, 'include', 'x')).toThrow(/Pick another option/);
  });

  it('keeps the old change, writes a default reason, and refuses a second overrule', () => {
    const id = answered('ai');
    const result = overruleDecision(root, id, 'exclude', '   ');
    const written = JSON.parse(readFileSync(result.path, 'utf8')) as Record<string, unknown>;
    expect(written).toMatchObject({
      change: 'chg-edges',
      rationale: `Overrules ${id}.`,
      overrules: id,
    });
    expect(overruledBy(root, id)).toBe(result.id);
    expect(() => overruleDecision(root, id, 'exclude', 'again')).toThrow(/already overruled/);
    expect(
      reviewOf(root, {
        ...JSON.parse(readFileSync(join(root, `.paqad/decisions/resolved/${id}.json`), 'utf8')),
      } as never),
    ).toBe('overruled');
  });

  it('carries over whatever change the old answer had', () => {
    const id = answered('ai', undefined);
    const old = JSON.parse(
      readFileSync(join(root, `.paqad/decisions/resolved/${id}.json`), 'utf8'),
    ) as { change?: string };
    const result = overruleDecision(root, id, 'exclude', 'noise');
    expect((JSON.parse(readFileSync(result.path, 'utf8')) as { change?: string }).change).toBe(
      old.change,
    );
  });

  it('finds no overrule with no folder, skips unreadable files, and passes a person answer through', () => {
    expect(overruledBy(root, 'D-X')).toBeNull();
    const folder = join(root, '.paqad/decisions/resolved');
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'broken.json'), '{ nope');
    writeFileSync(join(folder, 'other.json'), JSON.stringify({ id: 'D-O', overrules: 'D-Z' }));
    writeFileSync(join(folder, 'note.txt'), 'x');
    expect(overruledBy(root, 'D-X')).toBeNull();
    expect(overruledBy(root, 'D-Z')).toBe('D-O');
    expect(reviewOf(root, { decided_by: { kind: 'human' } })).toBeNull();
    expect(reviewOf(root, { decided_by: { kind: 'ai' } })).toBe('not reviewed');
  });

  it('marks every agent answer as AI and refuses a human responder', () => {
    expect(assertMarkedAsAi(' paqad-auto ')).toBe('paqad-auto');
    expect(() => assertMarkedAsAi('human')).toThrow(/marked as AI/);
    expect(() => assertMarkedAsAi('  ')).toThrow(/marked as AI/);
  });
});
