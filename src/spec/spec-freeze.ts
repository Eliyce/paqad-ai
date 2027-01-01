import type {
  FeatureSpec,
  FrozenSpecMetadata,
  SpecFreezeEvaluation,
  SpecGroundingSection,
  SpecPipelineSection,
  SpecReviewSummary,
  SpecTaskSection,
  SpecTraceMap,
} from '@/core/types/feature-spec.js';
import type { SpecReviewReport } from '@/compliance/types.js';

import { choiceBlockers, type ChoiceFacts } from './choice-blockers.js';
import { frozenChoices, searchBlockers } from './search-blockers.js';

export interface SpecFreezeChecks {
  choices: ChoiceFacts;
  requireVisualAc?: { files: string[] };
}

export interface FreezeSpecInput {
  signed_off_by: string;
  frozen_at: string;
  spec_review?: SpecReviewReport | null;
  checks: SpecFreezeChecks;
  sections?: {
    task?: SpecTaskSection;
    grounding?: SpecGroundingSection;
    pipeline?: SpecPipelineSection;
    trace?: SpecTraceMap;
  };
}

export function specContentBlockers(
  spec: FeatureSpec,
  specReview?: SpecReviewReport | null,
  visual?: { files: string[] },
): string[] {
  const blockers: string[] = [];

  if (spec.behaviour.length === 0) {
    blockers.push('Spec has no behaviour statements.');
  }
  if (spec.acceptance_criteria.length === 0) {
    blockers.push('Spec has no acceptance criteria.');
  }
  if (spec.invariants.length === 0) {
    blockers.push('Spec has no invariants.');
  }

  for (const criterion of spec.acceptance_criteria) {
    if (!criterion.proof_type) {
      blockers.push(`Acceptance criterion ${criterion.criterion_id} has no proof_type.`);
    }
  }

  for (const invariant of spec.invariants) {
    if (!invariant.confirmed) {
      blockers.push(`Invariant ${invariant.invariant_id} is not human-confirmed.`);
    }
  }

  for (const question of spec.open_questions) {
    blockers.push(`Open question unresolved: ${question}`);
  }

  if (visual && !spec.acceptance_criteria.some((criterion) => criterion.proof_type === 'visual')) {
    blockers.push(
      `Visual evidence is on and this change touches frontend files (${visual.files.join(', ')}), so at least one acceptance criterion needs (proof: visual).`,
    );
  }

  if (specReview) {
    for (const defect of specReview.defects) {
      if (defect.severity === 'critical' && defect.status !== 'resolved') {
        blockers.push(`Critical spec-review defect open: ${defect.defect_id}`);
      }
    }
  }

  return blockers;
}

export function evaluateSpecFreeze(
  spec: FeatureSpec,
  specReview: SpecReviewReport | null,
  checks: SpecFreezeChecks,
): SpecFreezeEvaluation {
  const listed = [
    ...specContentBlockers(spec, specReview, checks.requireVisualAc),
    ...choiceBlockers(spec.choices ?? { listed: [], none: null }, checks.choices),
  ];
  const blockers = listed.length > 0 ? listed : searchBlockers(spec, checks.choices.search);
  return { can_freeze: blockers.length === 0, blockers };
}

export function freezeSpec(spec: FeatureSpec, input: FreezeSpecInput): FeatureSpec {
  const evaluation = evaluateSpecFreeze(spec, input.spec_review ?? null, input.checks);
  if (!evaluation.can_freeze) {
    throw new Error(`Cannot freeze spec ${spec.spec_id}: ${evaluation.blockers.join('; ')}`);
  }

  const frozen: FrozenSpecMetadata = {
    frozen_at: input.frozen_at,
    spec_hash: spec.spec_hash,
    signed_off_by: input.signed_off_by,
  };

  const specReview = input.spec_review ? summarizeSpecReview(input.spec_review) : undefined;

  const { request, request_additions: additions, search } = input.checks.choices;
  const added = additions.reduce((length, addition) => length + addition.text.length, 0);
  return {
    ...spec,
    choices: frozenChoices(
      spec.choices!,
      search.record!,
      { first: request!.slice(0, request!.length - added), additions },
      input.signed_off_by,
      search.state!.kept,
    ),
    frozen,
    ...(specReview === undefined ? {} : { spec_review: specReview }),
    ...(input.sections?.task === undefined ? {} : { task: input.sections.task }),
    ...(input.sections?.grounding === undefined ? {} : { grounding: input.sections.grounding }),
    ...(input.sections?.pipeline === undefined ? {} : { pipeline: input.sections.pipeline }),
    ...(input.sections?.trace === undefined ? {} : { trace: input.sections.trace }),
  };
}

function summarizeSpecReview(report: SpecReviewReport): SpecReviewSummary {
  const open = report.defects.filter((defect) => defect.status !== 'resolved');
  return {
    reviewed_at: report.metadata.reviewed_at,
    defect_count: open.length,
    by_severity: {
      critical: open.filter((defect) => defect.severity === 'critical').length,
      major: open.filter((defect) => defect.severity === 'major').length,
      minor: open.filter((defect) => defect.severity === 'minor').length,
    },
  };
}

export function isFrozenSpecStale(spec: FeatureSpec, currentSpecHash: string): boolean {
  return spec.frozen !== null && spec.frozen.spec_hash !== currentSpecHash;
}
