import type { JSONSchemaType } from 'ajv';

import type {
  CostExpertLine,
  CostLine,
  CostStageLine,
  CostTokens,
  CostWindow,
} from '@/cost/change-cost.js';
import type { CommitGroup } from '@/delivery/commit-split.js';
import type { DuplicationRowFinding, RuleRunFinding } from '@/feature-evidence/bundle-ledgers.js';
import type {
  ChangeStartSource,
  DeliveryCi,
  DeliveryCiJob,
  DeliveryPr,
  DeliveryPush,
} from '@/feature-evidence/delivery.js';
import type { TechDebtIndexEntry } from '@/feature-evidence/tech-debt-index.js';
import type { FixProofState } from '@/fix-protocol/fix-proof-record.js';
import type { HldState } from '@/hld/store.js';
import type { ReviewKindId } from '@/review-runs/kinds.js';
import type { ReviewHeadline, ReviewViewStatus } from '@/review-runs/view.js';
import type { GateOwner } from '@/core/types/verification.js';
import type { VerdictKind } from '@/verification/verdict-kind.js';

import type { ChangeDiff } from './changed-files.js';
import type { HudNotRecordedChoice } from './choice-rows.js';
import type { HudPendingDecision, HudRatingDecision, HudResolvedRow } from './decision-rows.js';
import type { HudChief, HudChiefRulings, HudSeat, HudTrackRecord } from './high-table-view.js';
import type { RuleStopRecord } from './last-block.js';
import type { HudVerdictRecord } from './receipt-file.js';
import type {
  HudAcceptanceClaim,
  HudClaim,
  HudClosedChange,
  HudInterrupt,
  HudUsageStop,
  HudEstimate,
  HudEstimateFigures,
  HudCost,
  HudDeliveryPlan,
  HudFindings,
  HudFindingsScan,
  HudFixProofClaim,
  HudFlag,
  HudGate,
  HudHeadline,
  HudHighTable,
  HudOnboarding,
  HudPlanProgress,
  HudProofGate,
  HudProofStep,
  HudReview,
  HudRung,
  HudScopeReason,
  HudShip,
  HudShipCommit,
  HudSignoff,
  HudSnapshot,
  HudStage,
  HudStageProof,
  HudStartPoint,
  HudTimelineEntry,
  HudTone,
  HudWorkflow,
} from './snapshot.js';
import type { HudStageRun } from './stage-run.js';

export const HUD_SNAPSHOT_SCHEMA_ID = 'paqad://schemas/hud-snapshot.json';

const HUD_SNAPSHOT_FORMAT = 'paqad.hud/3';

type RequiredKey<T> = { [K in keyof T]-?: undefined extends T[K] ? never : K }[keyof T] & string;

function needs<T>() {
  return <const V extends readonly RequiredKey<T>[]>(
    values: V & ([Exclude<RequiredKey<T>, V[number]>] extends [never] ? unknown : never),
  ): V => values;
}

function every<T extends string | boolean | null>() {
  return <const V extends readonly T[]>(
    values: V & ([Exclude<T, V[number]>] extends [never] ? unknown : never),
  ): V => values;
}

const isNull = { type: 'null', nullable: true } as const;

function orNull<const S>(schema: S) {
  return { anyOf: [schema, isNull] } as const;
}

function maybeNull<const S>(schema: S) {
  return { anyOf: [schema, isNull], nullable: true } as const;
}

const text = { type: 'string' } as const;
const optionalText = { type: 'string', nullable: true } as const;
const nullableText = orNull(text);
const num = { type: 'number' } as const;
const optionalNum = { type: 'number', nullable: true } as const;
const nullableNum = orNull(num);
const flag = { type: 'boolean' } as const;
const optionalFlag = { type: 'boolean', nullable: true } as const;
const nullableFlag = orNull(flag);
const texts = { type: 'array', items: text } as const;
const optionalTexts = { type: 'array', items: text, nullable: true } as const;
const onlyTrue = { type: 'boolean', nullable: true, enum: [true, null] } as const;

const tones = every<HudTone>()(['neutral', 'working', 'needs-you', 'good', 'warn', 'bad']);
const rungs = every<HudRung>()(['done', 'committed', 'pr-open']);
const scopeReasons = every<HudScopeReason>()([
  'qualified',
  'finished',
  'no-active-change',
  'no-change-yet',
  'closed',
  'other-branch',
  'not-feature-route',
  'no-row-this-episode',
]);

const headline: JSONSchemaType<HudHeadline> = {
  type: 'object',
  required: needs<HudHeadline>()(['text', 'tone']),
  properties: {
    text,
    tone: { type: 'string', enum: tones },
    row: optionalNum,
    word: optionalText,
    rung: { type: 'string', nullable: true, enum: [...rungs, null] },
    note: optionalText,
    gap: optionalText,
    clock_from: optionalText,
  },
};

const workflow: JSONSchemaType<HudWorkflow> = {
  type: 'object',
  required: needs<HudWorkflow>()(['name', 'started_at', 'tokens', 'usd', 'unpriced']),
  properties: {
    name: text,
    started_at: nullableText,
    tokens: nullableNum,
    usd: nullableNum,
    unpriced: texts,
  },
};

const stage: JSONSchemaType<HudStage> = {
  type: 'object',
  required: needs<HudStage>()([
    'stage',
    'state',
    'mandatory',
    'started_at',
    'ended_at',
    'first_started_at',
    'last_ended_at',
    'runs',
    'duration_ms',
    'duration_unreliable',
    'agent',
    'proof_file',
  ]),
  properties: {
    stage: text,
    state: text,
    mandatory: flag,
    started_at: nullableText,
    ended_at: nullableText,
    first_started_at: nullableText,
    last_ended_at: nullableText,
    runs: num,
    duration_ms: nullableNum,
    duration_unreliable: flag,
    agent: nullableText,
    proof_file: nullableText,
    record_gap: onlyTrue,
    no_report: onlyTrue,
  },
};

const timelineEntry: JSONSchemaType<HudTimelineEntry> = {
  type: 'object',
  required: needs<HudTimelineEntry>()(['at', 'kind', 'stage', 'note']),
  properties: {
    at: text,
    kind: text,
    stage: nullableText,
    note: nullableText,
    agent: optionalText,
    own_agent: optionalFlag,
    duration_ms: optionalNum,
    count: optionalNum,
    picked: optionalNum,
    standing: optionalNum,
    findings: optionalNum,
    verdict: optionalText,
    title: optionalText,
    issue: optionalText,
    decision: optionalText,
    lane: optionalText,
    sha: optionalText,
    subject: optionalText,
    number: optionalNum,
    requirements: optionalNum,
    criteria: optionalNum,
    state: optionalText,
  },
};

const seatTokens: JSONSchemaType<CostTokens> = {
  type: 'object',
  required: needs<CostTokens>()(['input', 'output', 'cache_read', 'cache_write', 'total']),
  properties: { input: num, output: num, cache_read: num, cache_write: num, total: num },
};

const trackRecord: JSONSchemaType<HudTrackRecord> = {
  type: 'object',
  required: needs<HudTrackRecord>()(['changes', 'changed_spec', 'empty', 'avg_tokens']),
  properties: { changes: num, changed_spec: num, empty: num, avg_tokens: num },
};

const SEAT_REQUIRED = [
  'role',
  'reason',
  'origin',
  'state',
  'seated_at',
  'started_at',
  'done_at',
  'budget_tokens',
  'clamped',
  'tokens_estimate',
  'tokens',
  'tokens_exact',
  'findings',
  'late',
  'track_record',
] as const;

const SEAT_PROPERTIES = {
  role: text,
  reason: nullableText,
  origin: nullableText,
  state: { type: 'string', enum: every<HudSeat['state']>()(['seated', 'writing', 'done']) },
  seated_at: nullableText,
  started_at: nullableText,
  done_at: nullableText,
  budget_tokens: nullableNum,
  clamped: nullableFlag,
  tokens_estimate: nullableNum,
  tokens: orNull(seatTokens),
  tokens_exact: flag,
  findings: nullableNum,
  late: flag,
  track_record: orNull(trackRecord),
} as const;

const seat: JSONSchemaType<HudSeat> = {
  type: 'object',
  required: needs<HudSeat>()(SEAT_REQUIRED),
  properties: SEAT_PROPERTIES,
};

const chief: JSONSchemaType<HudChief> = {
  type: 'object',
  required: needs<HudChief>()([...SEAT_REQUIRED, 'verdict']),
  properties: { ...SEAT_PROPERTIES, verdict: nullableText },
};

function rows<K extends string>(keys: readonly K[]) {
  return {
    type: 'array',
    items: {
      type: 'object',
      required: keys,
      properties: Object.fromEntries(keys.map((key) => [key, text])) as Record<K, typeof text>,
    },
  } as const;
}

const pendingDecision: JSONSchemaType<HudPendingDecision> = {
  type: 'object',
  required: needs<HudPendingDecision>()([
    'id',
    'category',
    'question',
    'at',
    'file',
    'lowest',
    'score_state',
    'waits',
    'readable',
  ]),
  properties: {
    id: text,
    category: text,
    question: text,
    at: text,
    file: text,
    lowest: nullableNum,
    score_state: { type: 'string', enum: ['rated', 'unrated', 'mismatch'] },
    waits: nullableText,
    waits_reason: optionalText,
    readable: flag,
  },
};

const ratingDecision: JSONSchemaType<HudRatingDecision> = {
  type: 'object',
  required: needs<HudRatingDecision>()([
    'id',
    'category',
    'question',
    'at',
    'file',
    'lowest',
    'score_state',
    'waits',
    'readable',
    'step',
    'retry',
  ]),
  properties: {
    ...pendingDecision.properties!,
    step: {
      type: 'string',
      enum: ['earlier-answers', 'assessor', 'improver', 'adjudicator', 'auto'],
    },
    retry: nullableNum,
  },
} as JSONSchemaType<HudRatingDecision>;

const notRecordedChoice: JSONSchemaType<HudNotRecordedChoice> = {
  type: 'object',
  required: needs<HudNotRecordedChoice>()(['key', 'text', 'place', 'next']),
  properties: { key: text, text, place: text, next: nullableText },
};

const resolvedDecision: JSONSchemaType<HudResolvedRow> = {
  type: 'object',
  required: needs<HudResolvedRow>()([
    'id',
    'question',
    'chosen',
    'who',
    'at',
    'lowest',
    'score_state',
    'review',
    'file',
    'readable',
  ]),
  properties: {
    id: text,
    question: text,
    chosen: text,
    who: { type: 'string', enum: ['ai', 'human', 'recorded', 'earlier'] },
    at: text,
    lowest: nullableNum,
    score_state: { type: 'string', enum: ['rated', 'unrated', 'mismatch'] },
    review: nullableText,
    file: text,
    readable: flag,
    early_unproven: optionalFlag,
  },
};

const table: JSONSchemaType<HudHighTable> = {
  type: 'object',
  required: needs<HudHighTable>()([
    'skipped',
    'met_after_freeze',
    'seats',
    'chief',
    'rulings',
    'gaps',
    'questions',
    'credits',
  ]),
  properties: {
    skipped: flag,
    met_after_freeze: flag,
    seats: { type: 'array', items: seat },
    chief: orNull(chief),
    rulings: orNull({
      type: 'object',
      required: needs<HudChiefRulings>()([
        'accepted',
        'declined',
        'conflicts',
        'merged',
        'renames',
        'settled',
      ]),
      properties: {
        accepted: texts,
        declined: rows(['id', 'reason']),
        conflicts: rows(['target', 'recommendation', 'rationale']),
        merged: rows(['target', 'merged_claim', 'rationale']),
        renames: rows(['id', 'target']),
        settled: rows(['target', 'chosen', 'source']),
      },
    }),
    gaps: {
      type: 'array',
      items: {
        type: 'object',
        required: needs<HudHighTable['gaps'][number]>()(['area', 'why_it_matters', 'question']),
        properties: { area: text, why_it_matters: text, question: nullableText },
      },
    },
    questions: orNull({
      type: 'object',
      required: needs<NonNullable<HudHighTable['questions']>>()(['asked', 'auto_answered']),
      properties: { asked: num, auto_answered: rows(['question', 'source']) },
    }),
    credits: {
      type: 'array',
      items: {
        type: 'object',
        required: needs<HudHighTable['credits'][number]>()(['line', 'roles']),
        properties: { line: text, roles: texts },
      },
    },
  },
};

const claim: JSONSchemaType<HudClaim> = {
  oneOf: [
    {
      type: 'object',
      required: needs<HudFixProofClaim>()(['kind', 'proof', 'label', 'verdict', 'test_id']),
      properties: {
        kind: { type: 'string', const: 'fix-proof' },
        proof: {
          type: 'string',
          enum: every<FixProofState>()([
            'none',
            'red',
            'red-green',
            'green-only',
            'not-reproduced',
            'held',
          ]),
        },
        label: text,
        verdict: { type: 'string', enum: ['pass', 'inconclusive'] },
        test_id: nullableText,
      },
    },
    {
      type: 'object',
      required: needs<HudAcceptanceClaim>()(['kind', 'id', 'label', 'test_id', 'verdict']),
      properties: {
        kind: { type: 'string', const: 'acceptance' },
        id: text,
        label: text,
        test_id: nullableText,
        verdict: { type: 'string', enum: ['pass', 'mapped', 'missing'] },
      },
    },
  ],
};

const gate: JSONSchemaType<HudGate> = {
  type: 'object',
  required: needs<HudGate>()(['name', 'required', 'strength', 'verdict']),
  properties: {
    name: text,
    required: flag,
    strength: orNull({
      type: 'string',
      enum: ['deterministic', 'llm-judged', null],
    }),
    verdict: {
      type: 'string',
      enum: every<HudGate['verdict']>()([
        'pass',
        'fail',
        'inconclusive',
        'not-required',
        'did-not-run',
        'pending',
        'not-judged',
      ]),
    },
    owner: {
      type: 'string',
      nullable: true,
      enum: [...every<GateOwner>()(['work', 'paqad-record']), null],
    },
  },
};

const hudFlag: JSONSchemaType<HudFlag> = {
  type: 'object',
  required: needs<HudFlag>()(['id', 'text']),
  properties: { id: text, text },
};

const lineRange = {
  type: 'object',
  required: ['start', 'end'],
  properties: { start: num, end: num },
} as const;

const ruleFinding: JSONSchemaType<RuleRunFinding> = {
  type: 'object',
  required: needs<RuleRunFinding>()(['rule_id', 'file', 'line', 'message', 'severity']),
  properties: { rule_id: text, file: text, line: nullableNum, message: text, severity: text },
};

const nearCopy: JSONSchemaType<DuplicationRowFinding> = {
  type: 'object',
  required: needs<DuplicationRowFinding>()([
    'file',
    'line_range',
    'matched_file',
    'matched_symbol',
    'matched_line_range',
    'similarity',
    'matched_callers',
    'kind',
  ]),
  properties: {
    file: text,
    line_range: lineRange,
    matched_file: text,
    matched_symbol: nullableText,
    matched_line_range: lineRange,
    similarity: num,
    matched_callers: num,
    kind: { type: 'string', enum: ['deterministic', 'heuristic'] },
  },
};

function scan<I>(items: I) {
  return {
    type: 'object',
    required: needs<HudFindingsScan<unknown>>()([
      'status',
      'total',
      'counts',
      'blocking',
      'from_cache',
      'items',
      'overflow',
      'recorded_at',
    ]),
    properties: {
      status: { type: 'string', enum: ['open', 'clean', 'did not run'] },
      total: nullableNum,
      counts: orNull({
        type: 'object',
        required: [],
        additionalProperties: num,
      }),
      blocking: flag,
      from_cache: flag,
      items: orNull({ type: 'array', items }),
      overflow: num,
      recorded_at: nullableText,
    },
  } as const;
}

const rulesScan: JSONSchemaType<HudFindingsScan<RuleRunFinding>> = scan(ruleFinding);
const nearCopiesScan: JSONSchemaType<HudFindingsScan<DuplicationRowFinding>> = scan(nearCopy);

const lastBlock: JSONSchemaType<RuleStopRecord> = {
  type: 'object',
  required: needs<RuleStopRecord>()([
    'rule',
    'title',
    'file',
    'tool_use_id',
    'managed',
    'sole',
    'at',
    'diff',
    'token',
    'used',
    'allowed_once',
    'session',
  ]),
  properties: {
    rule: text,
    title: nullableText,
    file: text,
    tool_use_id: nullableText,
    managed: flag,
    sole: flag,
    at: text,
    diff: text,
    token: text,
    used: flag,
    allowed_once: flag,
    session: text,
  },
};

const deliveryPlan: JSONSchemaType<HudDeliveryPlan> = {
  type: 'object',
  required: needs<HudDeliveryPlan>()(['commit', 'push', 'pr', 'ci', 'merge', 'reason']),
  properties: { commit: flag, push: flag, pr: flag, ci: flag, merge: flag, reason: nullableText },
};

const planProgress: JSONSchemaType<HudPlanProgress> = {
  type: 'object',
  required: needs<HudPlanProgress>()(['steps', 'done']),
  properties: { steps: num, done: num },
};

const commitGroup: JSONSchemaType<CommitGroup> = {
  type: 'object',
  required: needs<CommitGroup>()(['count', 'tickets', 'merges', 'untagged']),
  properties: { count: num, tickets: texts, merges: num, untagged: num },
};

const prStates = every<NonNullable<DeliveryPr['state']>>()(['open', 'merged', 'closed']);

const push: JSONSchemaType<DeliveryPush> = {
  type: 'object',
  required: needs<DeliveryPush>()(['state', 'branch', 'sha', 'at']),
  properties: {
    state: { type: 'string', enum: ['pushed', 'failed'] },
    branch: nullableText,
    sha: nullableText,
    at: text,
  },
};

const pr: JSONSchemaType<DeliveryPr> = {
  type: 'object',
  required: needs<DeliveryPr>()(['number', 'url', 'draft', 'at']),
  properties: {
    number: nullableNum,
    url: nullableText,
    draft: nullableFlag,
    state: { type: 'string', nullable: true, enum: [...prStates, null] },
    head_sha: optionalText,
    title: optionalText,
    changed_files: optionalNum,
    additions: optionalNum,
    deletions: optionalNum,
    first_at: optionalText,
    at: text,
  },
};

const ciJob: JSONSchemaType<DeliveryCiJob> = {
  type: 'object',
  required: needs<DeliveryCiJob>()(['status', 'conclusion', 'started_at', 'completed_at']),
  properties: {
    status: nullableText,
    conclusion: nullableText,
    started_at: nullableText,
    completed_at: nullableText,
  },
};

const ci: JSONSchemaType<DeliveryCi> = {
  type: 'object',
  required: needs<DeliveryCi>()(['sha', 'state', 'done', 'total', 'reason', 'source', 'at']),
  properties: {
    sha: nullableText,
    state: {
      type: 'string',
      enum: every<DeliveryCi['state']>()(['pass', 'fail', 'pending', 'unknown']),
    },
    done: nullableNum,
    total: nullableNum,
    reason: nullableText,
    source: { type: 'string', enum: ['deliver', 'ci-gate', 'stop-check'] },
    jobs: { type: 'array', nullable: true, items: ciJob },
    at: text,
  },
};

const diff: JSONSchemaType<ChangeDiff> = {
  type: 'object',
  required: needs<ChangeDiff>()(['additions', 'deletions', 'partial']),
  properties: { additions: num, deletions: num, partial: flag },
};

const shipCommit: JSONSchemaType<HudShipCommit> = {
  type: 'object',
  required: needs<HudShipCommit>()(['sha', 'subject', 'own']),
  properties: { sha: text, subject: text, own: nullableFlag },
};

const ship: JSONSchemaType<HudShip> = {
  type: 'object',
  required: needs<HudShip>()([
    'commits',
    'commit_list',
    'commit_decision',
    'merge_commit',
    'push',
    'push_current',
    'pr',
    'pr_state',
    'pr_title',
    'pr_files',
    'pr_additions',
    'pr_deletions',
    'ci',
    'ci_read_at',
    'all_green',
    'merged',
    'own',
    'inherited',
    'inherited_count',
    'files_changed',
    'diff',
  ]),
  properties: {
    commits: num,
    commit_list: { type: 'array', items: shipCommit },
    commit_decision: nullableText,
    merge_commit: nullableText,
    push: orNull(push),
    push_current: flag,
    pr: orNull(pr),
    pr_state: orNull({ type: 'string', enum: prStates }),
    pr_title: nullableText,
    pr_files: nullableNum,
    pr_additions: nullableNum,
    pr_deletions: nullableNum,
    ci: orNull(ci),
    ci_read_at: nullableText,
    all_green: flag,
    merged: flag,
    own: orNull(commitGroup),
    inherited: orNull(commitGroup),
    inherited_count: num,
    files_changed: nullableNum,
    diff: orNull(diff),
  },
};

const signoff: JSONSchemaType<HudSignoff> = {
  type: 'object',
  required: needs<HudSignoff>()(['state', 'ref', 'posted_at', 'checked_at', 'link']),
  properties: {
    state: {
      type: 'string',
      enum: every<HudSignoff['state']>()([
        'pending',
        'writing',
        ...every<HldState>()([
          'awaiting_sign_off',
          'approved',
          'changes_requested',
          'skipped',
          'not_posted',
        ]),
      ]),
    },
    ref: nullableText,
    posted_at: nullableText,
    checked_at: nullableText,
    link: nullableText,
  },
};

const verdictKinds = every<VerdictKind>()(['pass', 'fail', 'inconclusive']);

const verdict: JSONSchemaType<HudVerdictRecord> = {
  type: 'object',
  required: needs<HudVerdictRecord>()([
    'schema',
    'session_id',
    'change',
    'word',
    'kind',
    'passed',
    'reasons',
    'written_at',
  ]),
  properties: {
    schema: { type: 'string', const: 'paqad.hud-verdict/1' },
    session_id: text,
    change: nullableText,
    word: text,
    kind: { type: 'string', enum: verdictKinds },
    passed: flag,
    reasons: texts,
    work_kind: { type: 'string', nullable: true, enum: [...verdictKinds, null] },
    work_reasons: optionalTexts,
    record_gaps: optionalTexts,
    written_at: text,
  },
};

const costLine = {
  type: 'object',
  required: ['tokens', 'usd'],
  properties: { tokens: seatTokens, usd: nullableNum },
} as const;

const stageCost: JSONSchemaType<CostStageLine> = {
  type: 'object',
  required: needs<CostStageLine>()(['tokens', 'usd', 'stage']),
  properties: { ...costLine.properties, stage: text },
};

const expertCost: JSONSchemaType<CostExpertLine> = {
  type: 'object',
  required: needs<CostExpertLine>()(['tokens', 'usd', 'role', 'exact']),
  properties: { ...costLine.properties, role: text, exact: flag },
};

const chiefCost: JSONSchemaType<CostLine & { exact: boolean }> = {
  type: 'object',
  required: needs<CostLine & { exact: boolean }>()(['tokens', 'usd', 'exact']),
  properties: { ...costLine.properties, exact: flag },
};

const cost: JSONSchemaType<HudCost> = {
  type: 'object',
  required: needs<HudCost>()([
    'computed_at',
    'window',
    'scope',
    'price_table_date',
    'price_source',
    'basis',
    'label',
    'plan_note',
    'tokens',
    'usd',
    'unpriced_models',
    'by_stage',
    'by_expert',
    'chief',
    'not_counted',
    'live',
  ]),
  properties: {
    computed_at: text,
    window: {
      type: 'object',
      required: needs<CostWindow>()(['from', 'to', 'sealed', 'sealed_by']),
      properties: {
        from: text,
        to: text,
        sealed: flag,
        sealed_by: orNull({ type: 'string', enum: ['receipt', 'close'] }),
      },
    },
    scope: { type: 'string', enum: every<HudCost['scope']>()(['change', 'whole-session']) },
    price_table_date: text,
    price_source: text,
    basis: text,
    label: text,
    plan_note: text,
    tokens: seatTokens,
    usd: nullableNum,
    unpriced_models: texts,
    by_stage: { type: 'array', items: stageCost },
    by_expert: { type: 'array', items: expertCost },
    chief: orNull(chiefCost),
    not_counted: texts,
    live: flag,
  },
};

const techDebtEntry: JSONSchemaType<TechDebtIndexEntry> = {
  type: 'object',
  required: needs<TechDebtIndexEntry>()(['id', 'title', 'kind', 'severity']),
  properties: { id: text, title: text, kind: text, severity: text },
};

const startPoint: JSONSchemaType<HudStartPoint> = {
  type: 'object',
  required: needs<HudStartPoint>()(['source', 'base', 'files_known']),
  properties: {
    source: {
      type: 'string',
      enum: every<ChangeStartSource>()(['start_commit', 'fork-point', 'fallback-base']),
    },
    base: nullableText,
    files_known: flag,
  },
};

const proofStep: JSONSchemaType<HudProofStep> = {
  type: 'object',
  required: needs<HudProofStep>()(['id', 'words', 'detail', 'state']),
  properties: {
    id: text,
    words: text,
    detail: nullableText,
    state: {
      type: 'string',
      enum: every<HudProofStep['state']>()(['done', 'failed', 'not-yet']),
    },
  },
};

const proofGate: JSONSchemaType<HudProofGate> = {
  type: 'object',
  required: needs<HudProofGate>()(['code', 'words', 'state']),
  properties: {
    code: text,
    words: text,
    state: {
      type: 'string',
      enum: every<HudProofGate['state']>()([
        'pass',
        'fail',
        'inconclusive',
        'did-not-run',
        'not-required',
        'not-judged',
      ]),
    },
  },
};

const stageRun: JSONSchemaType<HudStageRun> = {
  type: 'object',
  required: needs<HudStageRun>()([
    'agent',
    'recipe',
    'report',
    'tone',
    'turns',
    'tokens_used',
    'counting',
    'runs',
    'needs_look',
    'footnote',
    'line',
    'short_line',
  ]),
  properties: {
    agent: nullableText,
    recipe: text,
    report: text,
    tone: { type: 'string', enum: every<HudStageRun['tone']>()(['fail', 'cau', 'dim']) },
    turns: nullableNum,
    tokens_used: nullableNum,
    counting: flag,
    runs: num,
    needs_look: flag,
    footnote: nullableText,
    line: text,
    short_line: text,
  },
};

const stageProof: JSONSchemaType<HudStageProof> = {
  type: 'object',
  required: needs<HudStageProof>()(['stage', 'words', 'state', 'steps', 'gates']),
  properties: {
    stage: text,
    words: text,
    state: text,
    steps: { type: 'array', items: proofStep },
    gates: { type: 'array', items: proofGate },
    run: maybeNull(stageRun),
  },
};

const closedChange: JSONSchemaType<HudClosedChange> = {
  type: 'object',
  required: needs<HudClosedChange>()(['closed_at', 'word', 'new_commits']),
  properties: { closed_at: text, word: nullableText, new_commits: num },
};

const usageStop: JSONSchemaType<HudUsageStop> = {
  type: 'object',
  required: needs<HudUsageStop>()([
    'error',
    'change',
    'stage',
    'stopped_at',
    'resets_at',
    'auto_resume',
  ]),
  properties: {
    error: { type: 'string', const: 'rate_limit' },
    change: text,
    stage: text,
    stopped_at: text,
    resets_at: nullableText,
    auto_resume: flag,
  },
};

const interrupt: JSONSchemaType<HudInterrupt> = {
  type: 'object',
  required: needs<HudInterrupt>()(['change', 'stage', 'stopped_at']),
  properties: { change: text, stage: text, stopped_at: text },
};

const estimateFigures: JSONSchemaType<HudEstimateFigures> = {
  type: 'object',
  required: needs<HudEstimateFigures>()(['wall_ms', 'tokens', 'usd']),
  properties: { wall_ms: num, tokens: num, usd: num },
};

const estimate: JSONSchemaType<HudEstimate> = {
  type: 'object',
  required: needs<HudEstimate>()(['total', 'basis_line', 'lines']),
  properties: {
    total: {
      type: 'object',
      required: ['low', 'high'],
      properties: { low: estimateFigures, high: estimateFigures },
    },
    basis_line: text,
    lines: { type: 'array', items: text },
  },
};

const cardStages = {
  type: 'array',
  items: {
    type: 'object',
    required: ['label', 'state', 'mark'],
    properties: { label: text, state: text, mark: text },
  },
} as const;

const onboarding: JSONSchemaType<HudOnboarding> = {
  type: 'object',
  required: needs<HudOnboarding>()([
    'run_id',
    'status',
    'headline',
    'status_line',
    'alt',
    'stages',
  ]),
  properties: {
    run_id: nullableText,
    status: text,
    headline: text,
    status_line: nullableText,
    alt: text,
    stages: cardStages,
  },
};

const reviewHeadline: JSONSchemaType<ReviewHeadline> = {
  type: 'object',
  required: needs<ReviewHeadline>()(['row', 'text', 'signal']),
  properties: {
    row: {
      type: 'string',
      enum: every<ReviewHeadline['row']>()(['R0', 'R1', 'R2', 'R3', 'F1', 'F2', 'F3', 'F4']),
    },
    text,
    signal: {
      type: 'string',
      enum: every<ReviewHeadline['signal']>()(['muted', 'accent', 'caution', 'fail']),
    },
  },
};

const review: JSONSchemaType<HudReview> = {
  type: 'object',
  required: needs<HudReview>()([
    'kind',
    'route',
    'word',
    'run_id',
    'status',
    'headline',
    'status_line',
    'alt',
    'stages',
    'findings',
    'leads',
    'leads_note',
    'gaps',
    'resume_prompt',
    'updated_at',
    'finished_at',
  ]),
  properties: {
    kind: { type: 'string', enum: every<ReviewKindId>()(['security', 'design']) },
    route: text,
    word: text,
    run_id: text,
    status: {
      type: 'string',
      enum: every<ReviewViewStatus>()([
        'not_started',
        'running',
        'between',
        'stopped',
        'abandoned',
        'finished',
      ]),
    },
    headline: reviewHeadline,
    status_line: nullableText,
    alt: text,
    stages: cardStages,
    findings: {
      type: 'object',
      required: needs<HudReview['findings']>()([
        'critical',
        'high',
        'medium',
        'low',
        'info',
        'confirmed',
        'serious',
      ]),
      properties: {
        critical: num,
        high: num,
        medium: num,
        low: num,
        info: num,
        confirmed: num,
        serious: num,
      },
    },
    leads: num,
    leads_note: nullableText,
    gaps: rows(['code', 'stage', 'say']),
    resume_prompt: text,
    updated_at: text,
    finished_at: nullableText,
  },
};

export const HUD_SNAPSHOT_JSON_SCHEMA: JSONSchemaType<HudSnapshot> = {
  $id: HUD_SNAPSHOT_SCHEMA_ID,
  type: 'object',
  required: needs<HudSnapshot>()([
    'schema',
    'session_id',
    'generated_at',
    'scope',
    'workflow',
    'active',
    'route',
    'lane',
    'lane_reason',
    'headline',
    'change',
    'paused',
    'stages',
    'timeline',
    'table',
    'claims',
    'gates',
    'gates_expected',
    'flags',
    'rules',
    'findings',
    'decisions',
    'questions',
    'last_block',
    'delivery_plan',
    'plan',
    'ship',
    'signoff',
    'verdict',
    'receipt',
    'evidence_expected',
    'isolation',
    'cost',
    'tech_debt',
    'rule_overrides',
  ]),
  properties: {
    display_name: { type: 'string', nullable: true, maxLength: 40 },
    onboarding: maybeNull(onboarding),
    review: maybeNull(review),
    schema: { type: 'string', const: HUD_SNAPSHOT_FORMAT },
    session_id: text,
    generated_at: text,
    scope: {
      type: 'object',
      required: needs<HudSnapshot['scope']>()(['qualified', 'reason']),
      properties: {
        qualified: flag,
        reason: { type: 'string', enum: scopeReasons },
        branch: optionalText,
      },
    },
    workflow: orNull(workflow),
    active: flag,
    route: nullableText,
    lane: nullableText,
    lane_stages: optionalTexts,
    lane_reason: nullableText,
    headline,
    change: orNull({
      type: 'object',
      required: needs<NonNullable<HudSnapshot['change']>>()([
        'dir',
        'id',
        'issue',
        'title',
        'branch',
        'status',
      ]),
      properties: {
        dir: text,
        id: nullableText,
        issue: nullableText,
        title: nullableText,
        branch: nullableText,
        status: nullableText,
      },
    }),
    paused: {
      type: 'array',
      items: {
        type: 'object',
        required: needs<HudSnapshot['paused'][number]>()(['workflow', 'lane']),
        properties: { workflow: text, lane: nullableText },
      },
    },
    stages: { type: 'array', items: stage },
    timeline: { type: 'array', items: timelineEntry },
    table: orNull(table),
    claims: { type: 'array', items: claim },
    gates: { type: 'array', items: gate },
    gates_expected: texts,
    flags: { type: 'array', items: hudFlag },
    rules: {
      type: 'object',
      required: needs<HudSnapshot['rules']>()(['recorded', 'applicable', 'loaded_at']),
      properties: { recorded: flag, applicable: nullableNum, loaded_at: nullableText },
    },
    findings: orNull({
      type: 'object',
      required: needs<HudFindings>()(['rules', 'near_copies']),
      properties: { rules: rulesScan, near_copies: nearCopiesScan },
    }),
    decisions: {
      type: 'object',
      required: needs<HudSnapshot['decisions']>()([
        'pending',
        'resolved',
        'resolved_rows',
        'elsewhere',
      ]),
      properties: {
        pending: { type: 'array', items: pendingDecision },
        resolved: num,
        resolved_rows: { type: 'array', items: resolvedDecision },
        elsewhere: num,
        rating: { type: 'array', items: ratingDecision, nullable: true },
        not_recorded: { type: 'array', items: notRecordedChoice, nullable: true },
        no_choices: optionalFlag,
      },
    },
    questions: orNull({
      type: 'object',
      required: needs<NonNullable<HudSnapshot['questions']>>()([
        'asked',
        'answered',
        'auto_answered',
        'deferred',
      ]),
      properties: { asked: num, answered: num, auto_answered: num, deferred: num },
    }),
    last_block: orNull(lastBlock),
    delivery_plan: orNull(deliveryPlan),
    plan: orNull(planProgress),
    ship: orNull(ship),
    signoff: orNull(signoff),
    verdict: orNull(verdict),
    receipt: orNull({
      type: 'object',
      required: needs<NonNullable<HudSnapshot['receipt']>>()(['path']),
      properties: { path: text },
    }),
    evidence_expected: {
      type: 'array',
      items: {
        type: 'object',
        required: needs<HudSnapshot['evidence_expected'][number]>()([
          'file',
          'expectation',
          'present',
        ]),
        properties: {
          file: text,
          expectation: {
            type: 'string',
            enum: every<HudSnapshot['evidence_expected'][number]['expectation']>()([
              'always',
              'on here',
              'if present',
              'off here',
            ]),
          },
          present: flag,
        },
      },
    },
    isolation: orNull({
      type: 'object',
      required: needs<NonNullable<HudSnapshot['isolation']>>()([
        'status',
        'stages',
        'tokens_not_recarried',
      ]),
      properties: { status: text, stages: num, tokens_not_recarried: num },
    }),
    cost: orNull(cost),
    tech_debt: orNull({
      type: 'object',
      required: needs<NonNullable<HudSnapshot['tech_debt']>>()(['raised']),
      properties: { raised: { type: 'array', items: techDebtEntry } },
    }),
    rule_overrides: orNull({
      type: 'array',
      items: rows(['rule', 'file', 'by', 'at']).items,
    }),
    record_gaps: optionalTexts,
    repairs: {
      type: 'array',
      nullable: true,
      items: {
        type: 'object',
        required: needs<NonNullable<HudSnapshot['repairs']>[number]>()(['what', 'at']),
        properties: { what: text, at: nullableText },
      },
    },
    rung: { type: 'string', nullable: true, enum: [...rungs, null] },
    verdict_stale: onlyTrue,
    start_point: maybeNull(startPoint),
    proof: { type: 'array', nullable: true, items: stageProof },
    ledger_note: optionalText,
    closed_change: { ...closedChange, nullable: true },
    usage_stop: { ...usageStop, nullable: true },
    interrupt: { ...interrupt, nullable: true },
    estimate: { ...estimate, nullable: true },
  },
};
