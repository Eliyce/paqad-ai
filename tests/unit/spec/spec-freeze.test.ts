import { describe, expect, it } from 'vitest';

import type { FeatureSpec } from '@/core/types/feature-spec.js';
import type { SpecReviewReport } from '@/compliance/types.js';
import { evaluateSpecFreeze, freezeSpec, isFrozenSpecStale } from '@/spec/spec-freeze.js';

import { choiceFacts } from '../../shared/choice-list.js';

function frozenReadySpec(overrides: Partial<FeatureSpec> = {}): FeatureSpec {
  return {
    schema_version: '1',
    spec_id: 'S-102',
    spec_file: '.paqad/specs/S-102.md',
    spec_hash: 'hash-1',
    behaviour: ['FR-1: does a thing'],
    acceptance_criteria: [
      {
        criterion_id: 'AC-1',
        given: 'a',
        when: 'b',
        then: 'c',
        proof_type: 'automated',
        status: 'uncovered',
        source: 'planned',
        linked_requirement_ids: [],
      },
    ],
    invariants: [
      { invariant_id: 'INV-1', statement: 'never break', source: 'authored', confirmed: true },
    ],
    open_questions: [],
    choices: { listed: [], none: 'nothing was left open' },
    frozen: null,
    ...overrides,
  };
}

const CHECKS = { choices: choiceFacts() };

function reviewWith(severity: 'critical' | 'major', status: 'new' | 'resolved'): SpecReviewReport {
  return {
    metadata: {
      spec_file: '.paqad/specs/S-102.md',
      spec_hash: 'hash-1',
      reviewed_at: '2026-06-07T00:00:00Z',
      defect_count: 1,
      schema_version: 1,
    },
    defects: [
      {
        defect_id: 'SD-1',
        category: 'contradiction',
        severity,
        description: 'conflict',
        locations: [],
        suggested_resolution: 'fix it',
        affected_obligation_ids: null,
        status,
      },
    ],
    pattern_advisories: [],
  };
}

describe('evaluateSpecFreeze', () => {
  it('allows freeze when all three sections are present and clean', () => {
    expect(evaluateSpecFreeze(frozenReadySpec(), null, CHECKS)).toEqual({
      can_freeze: true,
      blockers: [],
    });
  });

  it('blocks when any of behaviour / acceptance / invariants is empty', () => {
    const result = evaluateSpecFreeze(
      frozenReadySpec({ behaviour: [], acceptance_criteria: [], invariants: [] }),
      null,
      CHECKS,
    );
    expect(result.can_freeze).toBe(false);
    expect(result.blockers).toEqual([
      'Spec has no behaviour statements.',
      'Spec has no acceptance criteria.',
      'Spec has no invariants.',
    ]);
  });

  it('blocks on an unconfirmed invariant', () => {
    const result = evaluateSpecFreeze(
      frozenReadySpec({
        invariants: [
          { invariant_id: 'INV-1', statement: 'x', source: 'compiled-rule', confirmed: false },
        ],
      }),
      null,
      CHECKS,
    );
    expect(result.can_freeze).toBe(false);
    expect(result.blockers).toContain('Invariant INV-1 is not human-confirmed.');
  });

  it('blocks on an open question', () => {
    const result = evaluateSpecFreeze(
      frozenReadySpec({ open_questions: ['Q1: unresolved?'] }),
      null,
      CHECKS,
    );
    expect(result.blockers).toContain('Open question unresolved: Q1: unresolved?');
  });

  it('blocks on a missing proof_type', () => {
    const spec = frozenReadySpec();
    spec.acceptance_criteria[0]!.proof_type = '' as never;
    const result = evaluateSpecFreeze(spec, null, CHECKS);
    expect(result.blockers).toContain('Acceptance criterion AC-1 has no proof_type.');
  });

  it('blocks on an open critical spec-review defect but ignores resolved or non-critical ones', () => {
    expect(
      evaluateSpecFreeze(frozenReadySpec(), reviewWith('critical', 'new'), CHECKS).can_freeze,
    ).toBe(false);
    expect(
      evaluateSpecFreeze(frozenReadySpec(), reviewWith('critical', 'resolved'), CHECKS).can_freeze,
    ).toBe(true);
    expect(
      evaluateSpecFreeze(frozenReadySpec(), reviewWith('major', 'new'), CHECKS).can_freeze,
    ).toBe(true);
  });
});

describe('freezeSpec', () => {
  it('stamps frozen metadata when the spec is freezable', () => {
    const frozen = freezeSpec(frozenReadySpec(), {
      checks: CHECKS,
      signed_off_by: 'haider',
      frozen_at: '2026-06-07T12:00:00Z',
    });
    expect(frozen.frozen).toEqual({
      frozen_at: '2026-06-07T12:00:00Z',
      spec_hash: 'hash-1',
      signed_off_by: 'haider',
    });
  });

  it('throws when the spec has blockers', () => {
    expect(() =>
      freezeSpec(frozenReadySpec({ open_questions: ['Q1: nope'] }), {
        checks: CHECKS,
        signed_off_by: 'haider',
        frozen_at: '2026-06-07T12:00:00Z',
      }),
    ).toThrow(/Cannot freeze spec S-102/);
  });

  it('folds the review defect summary into the frozen record (AC-2)', () => {
    const frozen = freezeSpec(frozenReadySpec(), {
      checks: CHECKS,
      signed_off_by: 'haider',
      frozen_at: '2026-06-07T12:00:00Z',
      spec_review: reviewWith('major', 'new'),
    });
    expect(frozen.spec_review).toEqual({
      reviewed_at: '2026-06-07T00:00:00Z',
      defect_count: 1,
      by_severity: { critical: 0, major: 1, minor: 0 },
    });
  });

  it('excludes resolved defects from the summary (EC-1)', () => {
    const frozen = freezeSpec(frozenReadySpec(), {
      checks: CHECKS,
      signed_off_by: 'haider',
      frozen_at: '2026-06-07T12:00:00Z',
      spec_review: reviewWith('critical', 'resolved'),
    });
    expect(frozen.spec_review).toEqual({
      reviewed_at: '2026-06-07T00:00:00Z',
      defect_count: 0,
      by_severity: { critical: 0, major: 0, minor: 0 },
    });
  });

  it('omits the summary entirely when no review was run', () => {
    const frozen = freezeSpec(frozenReadySpec(), {
      checks: CHECKS,
      signed_off_by: 'haider',
      frozen_at: '2026-06-07T12:00:00Z',
    });
    expect(frozen.spec_review).toBeUndefined();
  });
});

describe('isFrozenSpecStale', () => {
  it('is false for an unfrozen spec', () => {
    expect(isFrozenSpecStale(frozenReadySpec(), 'whatever')).toBe(false);
  });

  it('detects a changed source hash after freeze', () => {
    const frozen = freezeSpec(frozenReadySpec(), {
      checks: CHECKS,
      signed_off_by: 'haider',
      frozen_at: '2026-06-07T12:00:00Z',
    });
    expect(isFrozenSpecStale(frozen, 'hash-1')).toBe(false);
    expect(isFrozenSpecStale(frozen, 'hash-2')).toBe(true);
  });
});

describe('freezeSpec pipeline sections', () => {
  it('copies each section it is given into the frozen record', () => {
    const sections = {
      task: { intent: 'greet', scope: {} },
      grounding: { path: 'rag' as const, sparse: false, references: [] },
      pipeline: { produced: true, outcome: 'freeze' as const },
      trace: { 'FR-1': 'ticket:summary' },
    };
    const frozen = freezeSpec(frozenReadySpec(), {
      checks: CHECKS,
      signed_off_by: 'h',
      frozen_at: '2026-09-10T00:00:00.000Z',
      sections,
    });
    expect(frozen).toMatchObject(sections);
    expect('provenance' in frozen).toBe(false);
  });

  it('copies only the sections given', () => {
    const frozen = freezeSpec(frozenReadySpec(), {
      checks: CHECKS,
      signed_off_by: 'h',
      frozen_at: '2026-09-10T00:00:00.000Z',
      sections: { pipeline: { produced: false } },
    });
    expect(frozen.pipeline).toEqual({ produced: false });
    for (const key of ['task', 'grounding', 'trace']) expect(key in frozen, key).toBe(false);
  });

  it('writes no pipeline section when none is given (unchanged record)', () => {
    const frozen = freezeSpec(frozenReadySpec(), {
      checks: CHECKS,
      signed_off_by: 'h',
      frozen_at: '2026-09-10T00:00:00.000Z',
    });
    for (const key of ['provenance', 'task', 'grounding', 'pipeline', 'trace']) {
      expect(key in frozen, key).toBe(false);
    }
  });
});

describe('evaluateSpecFreeze — visual acceptance criterion', () => {
  const required = {
    ...CHECKS,
    requireVisualAc: { files: ['src/pages/Goals.tsx', 'src/goal.css'] },
  };
  const blocker =
    'Visual evidence is on and this change touches frontend files (src/pages/Goals.tsx, src/goal.css), so at least one acceptance criterion needs (proof: visual).';

  it('AC-7: refuses a frontend spec with no (proof: visual) criterion, naming the files', () => {
    const evaluation = evaluateSpecFreeze(frozenReadySpec(), null, required);
    expect(evaluation.can_freeze).toBe(false);
    expect(evaluation.blockers).toEqual([blocker]);
  });

  it('is cleared by a visual criterion', () => {
    const spec = frozenReadySpec();
    const visual = {
      ...spec.acceptance_criteria[0]!,
      criterion_id: 'AC-2',
      proof_type: 'visual' as const,
    };
    const evaluation = evaluateSpecFreeze(
      { ...spec, acceptance_criteria: [...spec.acceptance_criteria, visual] },
      null,
      required,
    );
    expect(evaluation.can_freeze).toBe(true);
  });

  it('adds nothing when the change is not frontend', () => {
    expect(evaluateSpecFreeze(frozenReadySpec(), null, CHECKS).can_freeze).toBe(true);
  });
});
