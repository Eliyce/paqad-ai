import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  applyCompatibleRulings,
  applyRenames,
  isSynthesisShaped,
  validateExpertSynthesis,
  type ExpertSynthesis,
} from '@/spec-pipeline/experts/synthesis.js';
import type { ExpertFinding } from '@/spec-pipeline/experts/types.js';
import { readExpertSynthesis, writeExpertSynthesis } from '@/spec-pipeline/run-store.js';
import type { MergedExpertNotes } from '@/spec-pipeline/experts/types.js';

const roots: string[] = [];
function tempRoot(): string {
  const r = mkdtempSync(join(tmpdir(), 'paqad-synth-'));
  roots.push(r);
  return r;
}
afterEach(() => {
  while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true });
});

const merged: MergedExpertNotes = {
  findings: [
    {
      id: 'EX-db-expert-1',
      target: 'invoices',
      claim: 'index it',
      kind: 'requirement',
      severity: 'should',
    },
  ],
  conflicts: [
    {
      target: 'orders',
      roles: ['db-expert', 'data-modeler'],
      claims: ['denormalise for reads', 'keep normalised'],
      finding_ids: ['EX-db-expert-2', 'EX-data-modeler-1'],
    },
  ],
};

function notes(claim: string) {
  return {
    claim,
    easy_maintenance: `${claim} keeps one code path`,
    security: 'no new secret is stored',
    cost_effectiveness: 'no extra service to run',
    usability: 'the person sees one answer',
  };
}

function qualities(...claims: string[]) {
  return claims.map(notes);
}

function validSynthesis(): ExpertSynthesis {
  return {
    verdict: 'ready',
    accepted: ['EX-db-expert-1'],
    declined: [],
    conflicts: [
      {
        target: 'orders',
        recommendation: 'denormalise for reads',
        rationale: 'reads dominate',
        claim_qualities: qualities('denormalise for reads', 'keep normalised'),
      },
    ],
    gaps: [],
    questions: [],
    tokens: 0,
  };
}

describe('synthesis renames', () => {
  it('accepts renames referencing a known finding id', () => {
    const withRename = {
      ...validSynthesis(),
      renames: [{ id: 'EX-db-expert-1', target: 'customers' }],
    };
    const result = validateExpertSynthesis(withRename, merged);
    expect(result.ok).toBe(true);
    expect(result.artifact?.renames).toEqual([{ id: 'EX-db-expert-1', target: 'customers' }]);
  });

  it('refuses a rename naming an id the merge does not know', () => {
    const bad = { ...validSynthesis(), renames: [{ id: 'EX-nope-9', target: 'customers' }] };
    expect(validateExpertSynthesis(bad, merged).error).toBe(
      'renames names "EX-nope-9", which the merge does not know',
    );
  });

  it('refuses a rename with an empty target', () => {
    const bad = { ...validSynthesis(), renames: [{ id: 'EX-db-expert-1', target: '' }] };
    expect(validateExpertSynthesis(bad, merged).error).toMatch(/needs a non-empty target/);
  });

  it('accepts a synthesis without renames', () => {
    expect(validateExpertSynthesis(validSynthesis(), merged).artifact?.renames).toBeUndefined();
  });

  it('applyRenames rewrites the target and keeps renamed_from, passing others through', () => {
    const findings: ExpertFinding[] = [
      {
        id: 'EX-db-expert-1',
        target: 'users table',
        claim: 'x',
        kind: 'requirement',
        severity: 'should',
      },
      {
        id: 'EX-db-expert-2',
        target: 'invoices',
        claim: 'y',
        kind: 'requirement',
        severity: 'should',
      },
    ];
    const out = applyRenames(findings, [{ id: 'EX-db-expert-1', target: 'customers' }]);
    expect(out[0]).toMatchObject({ target: 'customers', renamed_from: 'users table' });
    expect(out[1]).toEqual(findings[1]);
  });

  it('applyRenames with no renames returns the findings unchanged', () => {
    const findings: ExpertFinding[] = [
      {
        id: 'EX-db-expert-1',
        target: 'invoices',
        claim: 'x',
        kind: 'requirement',
        severity: 'should',
      },
    ];
    expect(applyRenames(findings)).toEqual(findings);
  });

  it('applyRenames is deterministic across 50 runs (INV-4)', () => {
    const findings: ExpertFinding[] = [
      {
        id: 'EX-db-expert-1',
        target: 'users table',
        claim: 'x',
        kind: 'requirement',
        severity: 'should',
      },
    ];
    const renames = [{ id: 'EX-db-expert-1', target: 'customers' }];
    const first = applyRenames(findings, renames);
    for (let i = 0; i < 50; i += 1) {
      expect(applyRenames(findings, renames)).toEqual(first);
    }
  });
});

describe('validateExpertSynthesis', () => {
  it('accepts a well-formed synthesis that covers every finding and resolves each conflict', () => {
    const result = validateExpertSynthesis(validSynthesis(), merged);
    expect(result.ok).toBe(true);
    expect(result.artifact?.accepted).toEqual(['EX-db-expert-1']);
    expect(result.artifact?.conflicts[0]?.recommendation).toBe('denormalise for reads');
  });

  it('accepts a JSON string as well as an object', () => {
    expect(validateExpertSynthesis(JSON.stringify(validSynthesis()), merged).ok).toBe(true);
  });

  it('rejects a bad verdict', () => {
    const bad = { ...validSynthesis(), verdict: 'maybe' };
    expect(validateExpertSynthesis(bad, merged).error).toMatch(/verdict/);
  });

  it('rejects an accepted id the merge does not know (the chief may not add findings, INV-7)', () => {
    const bad = { ...validSynthesis(), accepted: ['EX-db-expert-1', 'EX-invented-9'] };
    expect(validateExpertSynthesis(bad, merged).error).toMatch(/may not add findings/);
  });

  it('rejects a declined id the merge does not know', () => {
    const bad = { ...validSynthesis(), accepted: [], declined: [{ id: 'EX-nope-1', reason: 'x' }] };
    expect(validateExpertSynthesis(bad, merged).error).toMatch(/may not add findings/);
  });

  it('rejects a declined entry with an empty reason', () => {
    const bad = {
      ...validSynthesis(),
      accepted: [],
      declined: [{ id: 'EX-db-expert-1', reason: '' }],
    };
    expect(validateExpertSynthesis(bad, merged).error).toMatch(/non-empty reason/);
  });

  it('rejects a merged finding that is neither accepted nor declined', () => {
    const bad = { ...validSynthesis(), accepted: [], declined: [] };
    expect(validateExpertSynthesis(bad, merged).error).toMatch(/neither accepted nor declined/);
  });

  it('rejects a finding accepted and declined at once', () => {
    const bad = { ...validSynthesis(), declined: [{ id: 'EX-db-expert-1', reason: 'x' }] };
    expect(validateExpertSynthesis(bad, merged).error).toMatch(/appears twice/);
  });

  it('rejects a conflict count that does not match the merge', () => {
    const bad = { ...validSynthesis(), conflicts: [] };
    expect(validateExpertSynthesis(bad, merged).error).toMatch(
      /resolve each exactly once|conflict rows/,
    );
  });

  it('rejects a recommendation that is not one of the conflicting claims', () => {
    const bad = {
      ...validSynthesis(),
      conflicts: [{ target: 'orders', recommendation: 'do something else', rationale: 'r' }],
    };
    expect(validateExpertSynthesis(bad, merged).error).toMatch(/one of the conflicting claims/);
  });

  it('rejects a conflict target that is not a merge conflict', () => {
    const bad = {
      ...validSynthesis(),
      conflicts: [{ target: 'nope', recommendation: 'denormalise for reads', rationale: 'r' }],
    };
    expect(validateExpertSynthesis(bad, merged).error).toMatch(/not a merge conflict/);
  });

  it('rejects a conflict rationale that is empty', () => {
    const bad = {
      ...validSynthesis(),
      conflicts: [{ target: 'orders', recommendation: 'denormalise for reads', rationale: '' }],
    };
    expect(validateExpertSynthesis(bad, merged).error).toMatch(/non-empty rationale/);
  });

  it('rejects a non-object and non-JSON input', () => {
    expect(validateExpertSynthesis('{not json', merged).error).toMatch(/not valid JSON/);
    expect(validateExpertSynthesis(42, merged).error).toMatch(/must be an object/);
  });

  it('validates gap and top-level questions with the plain-language check when sources are given', () => {
    const withJargonGap = {
      ...validSynthesis(),
      gaps: [
        {
          area: 'currency',
          why_it_matters: 'non-default currency invoices',
          question: {
            business_text: 'idempotency key handling for the mutation',
            why_it_matters: 'matters',
            options: ['a', 'b'],
            grounded_in: null,
          },
        },
      ],
    };
    const result = validateExpertSynthesis(withJargonGap, merged, {
      terms: [],
      prompt: 'plain words',
    });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/plain language|flagged/);
  });

  it('accepts a needs-answers verdict with no conflicts when the merge has none', () => {
    const noConflicts: MergedExpertNotes = { findings: merged.findings, conflicts: [] };
    const result = validateExpertSynthesis(
      {
        verdict: 'needs-answers',
        accepted: ['EX-db-expert-1'],
        declined: [],
        gaps: [],
        questions: [],
        tokens: 5,
      },
      noConflicts,
    );
    expect(result.ok).toBe(true);
    expect(result.artifact?.conflicts).toEqual([]);
  });
});

describe('synthesis store io', () => {
  it('writes and reads the synthesis section, and reads null when absent', () => {
    const root = tempRoot();
    expect(readExpertSynthesis(root, 'c1')).toBeNull();
    writeExpertSynthesis(root, 'c1', validSynthesis());
    expect(readExpertSynthesis(root, 'c1')?.verdict).toBe('ready');
  });

  it('isSynthesisShaped is a light shape gate', () => {
    expect(isSynthesisShaped(null)).toBe(false);
    expect(isSynthesisShaped('not json')).toBe(false);
    expect(isSynthesisShaped(JSON.stringify({ verdict: 'ready' }))).toBe(false);
    expect(isSynthesisShaped(JSON.stringify(validSynthesis()))).toBe(true);
  });
});

describe('validateExpertSynthesis edge branches', () => {
  it('rejects a non-array accepted, declined, conflicts, gaps, or questions', () => {
    expect(validateExpertSynthesis({ verdict: 'ready', accepted: 'x' }, merged).error).toMatch(
      /accepted\[\]/,
    );
    expect(
      validateExpertSynthesis(
        { verdict: 'ready', accepted: [], declined: 'x' },
        { findings: [], conflicts: [] },
      ).error,
    ).toMatch(/declined\[\]/);
    const noConf: MergedExpertNotes = { findings: [], conflicts: [] };
    expect(
      validateExpertSynthesis(
        { verdict: 'ready', accepted: [], declined: [], conflicts: 'x', gaps: [] },
        noConf,
      ).error,
    ).toMatch(/conflicts must be an array/);
    expect(
      validateExpertSynthesis(
        { verdict: 'ready', accepted: [], declined: [], conflicts: [], gaps: 'x' },
        noConf,
      ).error,
    ).toMatch(/gaps must be an array/);
    expect(
      validateExpertSynthesis(
        { verdict: 'ready', accepted: [], declined: [], conflicts: [], gaps: [], questions: 'x' },
        noConf,
      ).error,
    ).toMatch(/questions must be an array/);
  });

  it('rejects a declined entry that is not an object', () => {
    expect(
      validateExpertSynthesis(
        { verdict: 'ready', accepted: [], declined: ['x'] },
        { findings: [], conflicts: [] },
      ).error,
    ).toMatch(/declined\[0\] must be an object/);
  });

  it('rejects a conflict row that is not an object and a gap that is not an object', () => {
    expect(
      validateExpertSynthesis(
        {
          verdict: 'ready',
          accepted: ['EX-db-expert-1'],
          declined: [],
          conflicts: ['x'],
          gaps: [],
        },
        merged,
      ).error,
    ).toMatch(/conflicts\[0\] must be an object/);
    const noConf: MergedExpertNotes = { findings: merged.findings, conflicts: [] };
    expect(
      validateExpertSynthesis(
        {
          verdict: 'ready',
          accepted: ['EX-db-expert-1'],
          declined: [],
          conflicts: [],
          gaps: ['x'],
        },
        noConf,
      ).error,
    ).toMatch(/gaps\[0\] must be an object/);
  });

  it('rejects a duplicate conflict target and a gap missing its fields', () => {
    const twoConflicts: MergedExpertNotes = {
      findings: [],
      conflicts: [
        {
          target: 'orders',
          roles: ['db-expert', 'data-modeler'],
          claims: ['a', 'b'],
          finding_ids: [],
        },
        {
          target: 'orders',
          roles: ['db-expert', 'data-modeler'],
          claims: ['a', 'b'],
          finding_ids: [],
        },
      ],
    };
    expect(
      validateExpertSynthesis(
        {
          verdict: 'ready',
          accepted: [],
          declined: [],
          conflicts: [
            {
              target: 'orders',
              recommendation: 'a',
              rationale: 'r',
              claim_qualities: qualities('a', 'b'),
            },
            { target: 'orders', recommendation: 'b', rationale: 'r' },
          ],
          gaps: [],
        },
        twoConflicts,
      ).error,
    ).toMatch(/twice/);
    const noConf: MergedExpertNotes = { findings: merged.findings, conflicts: [] };
    expect(
      validateExpertSynthesis(
        {
          verdict: 'ready',
          accepted: ['EX-db-expert-1'],
          declined: [],
          conflicts: [],
          gaps: [{ area: '', why_it_matters: 'w' }],
        },
        noConf,
      ).error,
    ).toMatch(/non-empty area/);
    expect(
      validateExpertSynthesis(
        {
          verdict: 'ready',
          accepted: ['EX-db-expert-1'],
          declined: [],
          conflicts: [],
          gaps: [{ area: 'a', why_it_matters: '' }],
        },
        noConf,
      ).error,
    ).toMatch(/non-empty why_it_matters/);
  });
});

describe('compatible and pick rulings', () => {
  const securityMerged: MergedExpertNotes = {
    findings: [],
    conflicts: [
      {
        target: 'tokens',
        roles: ['security-auditor', 'performance-analyst'],
        claims: ['rotate tokens hourly', 'cache tokens'],
        finding_ids: ['EX-security-auditor-1', 'EX-performance-analyst-1'],
        severities: ['must', 'should'],
      },
    ],
  };

  function base(conflicts: unknown[], m: MergedExpertNotes = merged): unknown {
    return {
      verdict: 'ready',
      accepted: m.findings.map((finding) => finding.id),
      declined: [],
      conflicts,
      gaps: [],
      questions: [],
    };
  }

  it('AC-3: refuses a compatible ruling with an empty or missing merged_claim', () => {
    for (const merged_claim of [undefined, '', '   ']) {
      const result = validateExpertSynthesis(
        base([{ target: 'orders', ruling: 'compatible', merged_claim, rationale: 'both hold' }]),
        merged,
      );
      expect(result.ok).toBe(false);
      expect(result.error).toBe(
        'conflicts[0] is ruled compatible and needs a non-empty merged_claim',
      );
      expect(result.error).not.toContain('\n');
    }
  });

  it('AC-3: refuses an unknown ruling value', () => {
    const result = validateExpertSynthesis(
      base([
        { target: 'orders', ruling: 'merge', recommendation: 'keep normalised', rationale: 'x' },
      ]),
      merged,
    );
    expect(result.error).toBe('conflicts[0] ruling must be one of pick | compatible');
  });

  it('AC-3: refuses a pick whose recommendation is not a verbatim claim', () => {
    const result = validateExpertSynthesis(
      base([
        { target: 'orders', ruling: 'pick', recommendation: 'something else', rationale: 'x' },
      ]),
      merged,
    );
    expect(result.error).toBe(
      'conflicts[0] recommendation must be one of the conflicting claims verbatim',
    );
  });

  it('AC-3: refuses a merge conflict that has no ruling entry', () => {
    const result = validateExpertSynthesis(base([]), merged);
    expect(result.ok).toBe(false);
    expect(result.error).toContain('resolve each exactly once');
    expect(result.error).not.toContain('\n');
  });

  it('AC-4: a synthesis written before rulings existed still validates and reads as pick', () => {
    const result = validateExpertSynthesis(validSynthesis(), merged);
    expect(result.ok).toBe(true);
    expect(result.artifact?.conflicts).toEqual([
      {
        target: 'orders',
        ruling: 'pick',
        recommendation: 'denormalise for reads',
        rationale: 'reads dominate',
        claim_qualities: qualities('denormalise for reads', 'keep normalised'),
      },
    ]);
  });

  it('AC-6: a compatible ruling validates and keeps the original claims and finding ids', () => {
    const result = validateExpertSynthesis(
      base([
        {
          target: 'orders',
          ruling: 'compatible',
          merged_claim: 'denormalise the read model and keep the write model normalised',
          rationale: 'both hold at once',
        },
      ]),
      merged,
    );
    expect(result.ok).toBe(true);
    expect(result.artifact?.conflicts).toEqual([
      {
        target: 'orders',
        ruling: 'compatible',
        merged_claim: 'denormalise the read model and keep the write model normalised',
        rationale: 'both hold at once',
        claims: ['denormalise for reads', 'keep normalised'],
        finding_ids: ['EX-db-expert-2', 'EX-data-modeler-1'],
      },
    ]);
  });

  it('AC-7: refuses a compatible ruling on a conflict with a must-level security-auditor finding', () => {
    const compatible = validateExpertSynthesis(
      base(
        [
          {
            target: 'tokens',
            ruling: 'compatible',
            merged_claim: 'rotate and cache',
            rationale: 'x',
          },
        ],
        securityMerged,
      ),
      securityMerged,
    );
    expect(compatible.ok).toBe(false);
    expect(compatible.error).toContain('must-level security-auditor finding');

    const pick = validateExpertSynthesis(
      base(
        [
          {
            target: 'tokens',
            ruling: 'pick',
            recommendation: 'rotate tokens hourly',
            rationale: 'x',
            claim_qualities: qualities('rotate tokens hourly', 'cache tokens'),
          },
        ],
        securityMerged,
      ),
      securityMerged,
    );
    expect(pick.ok).toBe(true);
  });

  it('AC-6 / AC-8: applyCompatibleRulings writes one merged finding with the strongest severity and invariant kind', () => {
    const findings = [
      {
        id: 'EX-db-expert-2',
        role: 'db-expert' as const,
        target: 'orders',
        claim: 'denormalise for reads',
        kind: 'requirement' as const,
        severity: 'should' as const,
      },
      {
        id: 'EX-data-modeler-1',
        role: 'data-modeler' as const,
        target: 'orders',
        claim: 'keep normalised',
        kind: 'invariant' as const,
        severity: 'must' as const,
      },
    ];
    const result = applyCompatibleRulings(
      findings,
      [
        {
          target: 'orders',
          ruling: 'compatible',
          merged_claim: 'denormalise reads, keep writes normalised',
          rationale: 'both hold',
          claims: ['denormalise for reads', 'keep normalised'],
          finding_ids: ['EX-db-expert-2', 'EX-data-modeler-1'],
        },
      ],
      ['EX-db-expert-1'],
    );
    expect(result.merged).toBe(1);
    expect(result.accepted).toEqual(['EX-db-expert-1', 'EX-db-expert-2']);
    expect(result.findings).toHaveLength(2);
    expect(result.findings[0]).toEqual({
      id: 'EX-db-expert-2',
      role: 'db-expert',
      target: 'orders',
      claim: 'denormalise reads, keep writes normalised',
      kind: 'invariant',
      severity: 'must',
      merged_from: ['EX-db-expert-2', 'EX-data-modeler-1'],
    });
    expect(result.findings[1]).toEqual(findings[1]);
  });

  it('applyCompatibleRulings leaves pick rulings alone', () => {
    const findings = [{ id: 'EX-db-expert-2', target: 'orders', claim: 'a' }];
    const result = applyCompatibleRulings(
      findings,
      [{ target: 'orders', ruling: 'pick', recommendation: 'a', rationale: 'x' }],
      [],
    );
    expect(result).toEqual({ findings, accepted: [], merged: 0 });
  });
});

describe('chief architect quality notes', () => {
  it('AC-38 refuses a pick missing any one of the four quality notes and names it', () => {
    for (const missing of ['easy_maintenance', 'security', 'cost_effectiveness', 'usability']) {
      const synthesis = validSynthesis();
      const claimQualities = qualities('denormalise for reads', 'keep normalised');
      delete (claimQualities[1] as Record<string, string>)[missing];
      synthesis.conflicts[0]!.claim_qualities = claimQualities;
      const result = validateExpertSynthesis(synthesis, merged);
      expect(result.ok).toBe(false);
      expect(result.error).toContain(missing.replace(/_/g, ' '));
      expect(result.error).toContain('keep normalised');
    }
  });

  it('AC-38 refuses a quality note that runs over one line', () => {
    const synthesis = validSynthesis();
    const claimQualities = qualities('denormalise for reads', 'keep normalised');
    claimQualities[0]!.security = 'first line\nsecond line';
    synthesis.conflicts[0]!.claim_qualities = claimQualities;
    expect(validateExpertSynthesis(synthesis, merged).error).toContain('security');
  });
});

describe('AC-6 claim_qualities is optional for new questions', () => {
  it('accepts a pick ruling with no quality notes, so the lens checks replace them', () => {
    const synthesis = validSynthesis();
    delete synthesis.conflicts[0]!.claim_qualities;
    const result = validateExpertSynthesis(synthesis, merged);
    expect(result.ok).toBe(true);
    expect(result.artifact?.conflicts[0]?.claim_qualities).toBeUndefined();
  });

  it('still refuses quality notes that are given but incomplete', () => {
    const synthesis = validSynthesis();
    synthesis.conflicts[0]!.claim_qualities = qualities('denormalise for reads');
    expect(validateExpertSynthesis(synthesis, merged).ok).toBe(false);
  });
});
