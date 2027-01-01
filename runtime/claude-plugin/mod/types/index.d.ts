export type LiveState = {
  turnId: string | null;
  turnStartedAt: number | null;
  editing: { toolUseId: string | null; file: string | null } | null;
  waitingOn: 'question' | null;
  waitingToolUseId: string | null;
  agents?: PaqadAgentsLive;
};

export type PaqadAgentsLive = {
  running: Array<{ id: string; description: string; status: string }>;
  lines: string[];
  finished: number;
};

export type PaqadTone = 'neutral' | 'working' | 'needs-you' | 'good' | 'warn' | 'bad';

export type PaqadHudStage = {
  stage: string;
  state: string;
  mandatory: boolean;
  started_at: string | null;
  ended_at: string | null;
  first_started_at?: string | null;
  last_ended_at?: string | null;
  runs?: number;
  record_gap?: boolean;
  no_report?: boolean;
  duration_unreliable: boolean;
  duration_ms: number | null;
  agent: string | null;
};

export type PaqadDeliveryPlan = {
  commit: boolean;
  push: boolean;
  pr: boolean;
  ci: boolean;
  merge: boolean;
  reason: string | null;
};

export type PaqadPlanProgress = { steps: number; done: number };

export type PaqadFindingsScan = {
  status: 'open' | 'clean' | 'did not run';
  total: number | null;
  blocking: boolean;
};

export type PaqadCostTokens = {
  input: number;
  output: number;
  cache_read: number;
  cache_write: number;
  total: number;
};

export type PaqadCostLine = { tokens: PaqadCostTokens; usd: number | null };

export type PaqadCostScope = 'change' | 'whole-session';

export type PaqadCost = {
  scope: PaqadCostScope;
  price_table_date: string;
  label: string;
  basis: string;
  plan_note: string;
  sealed: boolean;
  tokens: PaqadCostTokens;
  usd: number | null;
  unpriced_models: string[];
  by_stage: Array<PaqadCostLine & { stage: string }>;
  by_expert: Array<PaqadCostLine & { role: string; exact: boolean }>;
  chief: (PaqadCostLine & { exact: boolean }) | null;
  not_counted: string[];
  live: boolean;
};

export type PaqadSeatState = 'seated' | 'writing' | 'done';

export type PaqadSeat = {
  role: string;
  reason: string | null;
  origin: string | null;
  state: PaqadSeatState;
  seated_at: string | null;
  started_at: string | null;
  done_at: string | null;
  budget_tokens: number | null;
  clamped: boolean | null;
  tokens_estimate: number | null;
  tokens: PaqadCostTokens | null;
  tokens_exact: boolean;
  findings: number | null;
  late: boolean;
  track_record: PaqadTrackRecord | null;
};

export type PaqadTrackRecord = {
  changes: number;
  changed_spec: number;
  empty: number;
  avg_tokens: number;
};

export type PaqadChief = PaqadSeat & { verdict: string | null };

export type PaqadRulings = {
  accepted: string[];
  declined: Array<{ id: string; reason: string }>;
  conflicts: Array<{ target: string; recommendation: string; rationale: string }>;
  merged: Array<{ target: string; merged_claim: string; rationale: string }>;
  renames: Array<{ id: string; target: string }>;
  settled: Array<{ target: string; chosen: string; source: string }>;
};

export type PaqadHighTable = {
  skipped: boolean;
  met_after_freeze: boolean;
  seats: PaqadSeat[];
  chief: PaqadChief | null;
  rulings: PaqadRulings | null;
  gaps: Array<{ area: string; why_it_matters: string; question: string | null }>;
  questions: { asked: number; auto_answered: Array<{ question: string; source: string }> } | null;
  credits: Array<{ line: string; roles: string[] }>;
};

export type JourneyStageState =
  'todo' | 'running' | 'done' | 'degraded' | 'failed' | 'skipped' | 'gap';

export interface JourneyViewStage {
  id: string;
  index: number;
  name: string;
  label: string;
  running: string;
  state: JourneyStageState;
  mark: string;
  sub_progress: {
    done: number;
    total: number | null;
    current: string | null;
    words: string;
    eta_minutes: number | null;
  } | null;
  gaps: string[];
  started_at?: string | null;
  ended_at?: string | null;
}

export interface JourneyView {
  generated_at?: string;
  run_id: string | null;
  status: string;
  headline: { row: string; text: string; signal?: 'muted' | 'accent' | 'caution' | 'fail' };
  status_line: string | null;
  stages: JourneyViewStage[];
  current: string | null;
  alt: string;
  gaps: Array<{
    code: string;
    stage: string;
    footnote: string;
    next_action: string;
    say?: string;
  }>;
  button: 'Resume' | 'Commit' | null;
  celebrate: boolean;
  uncommitted_note: string | null;
  refusal: string | null;
  estimate?: string;
  planned?: { modules: number | null; packages: number | null; rules: number | null };
  left_out?: Array<{ path: string; reason: string }>;
  kind?: string;
  route?: string;
  word?: string;
  updated_at?: string;
  finished_at?: string | null;
  leads?: number;
  leads_note?: string | null;
  resume_prompt?: string;
  continue_words?: string;
}

export type PaqadPaneTab = 'table' | 'cost' | 'trust' | 'ships' | 'record' | 'decisions';

export type PaqadScoreState = 'rated' | 'unrated' | 'mismatch';

export type PaqadPendingDecision = {
  id: string;
  category: string;
  question: string;
  at: string;
  file: string;
  lowest: number | null;
  score_state: PaqadScoreState;
  waits: string | null;
  waits_reason: string | null;
  readable: boolean;
};

export type PaqadRatingDecision = PaqadPendingDecision & {
  step: string;
  retry: number | null;
};

export type PaqadNotRecordedChoice = {
  key: string;
  text: string;
  place: string;
  next: string | null;
};

export type PaqadDecidedRow = {
  id: string;
  question: string;
  chosen: string;
  who: 'ai' | 'human' | 'recorded' | 'earlier';
  at: string;
  lowest: number | null;
  score_state: PaqadScoreState;
  review: string | null;
  file: string;
  readable: boolean;
  early_unproven?: boolean;
};

export type TableSitting = {
  key: string;
  forwarded: boolean;
  picked: boolean;
};

export type PaqadLastBlock = {
  text: string;
  rule?: string;
  title?: string;
  file?: string;
  tool_use_id?: string;
  managed?: boolean;
  at?: string;
  token?: string;
  used?: boolean;
};

export type PaqadCommitGroup = {
  count: number;
  tickets: string[];
  merges: number;
  untagged: number;
};

export type PaqadGateStrength = 'deterministic' | 'llm-judged' | null;

export type PaqadGateOwner = 'work' | 'paqad-record';

export type PaqadGate = {
  name: string;
  verdict: string;
  required: boolean;
  strength: PaqadGateStrength;
  owner?: PaqadGateOwner;
};

export type PaqadRepair = { what: string; at: string | null };

export type PaqadProofStep = {
  id: string;
  words: string;
  detail: string | null;
  state: 'done' | 'failed' | 'not-yet';
};

export type PaqadProofGate = { code: string; words: string; state: string };

export type PaqadStageProof = {
  stage: string;
  words: string;
  state: string;
  steps: PaqadProofStep[];
  gates: PaqadProofGate[];
  run?: PaqadStageRun;
};

export type PaqadStageRun = {
  line: string;
  short_line: string;
  report: string;
  recipe: string;
  tone: 'fail' | 'cau' | 'dim';
  runs: number;
  needs_look: boolean;
  footnote: string | null;
};

export type PaqadRung = 'done' | 'committed' | 'pr-open';

export type PaqadHeadline = {
  text: string;
  tone: PaqadTone;
  row?: number;
  word?: string;
  rung?: PaqadRung;
  note?: string;
  gap?: string;
  clock_from?: string;
};

export type PaqadClaim = {
  kind: string;
  id: string | null;
  label: string;
  verdict: string;
  test_id: string | null;
};

export type PaqadCiJob = {
  name: string;
  status: string | null;
  conclusion: string | null;
  started_at: string | null;
  completed_at: string | null;
};

export type PaqadCi = {
  state: string;
  done: number | null;
  total: number | null;
  reason: string | null;
  jobs: PaqadCiJob[];
};

export type PaqadTimelineEntry = {
  at: string;
  kind: string;
  stage: string | null;
  note: string | null;
  agent?: string;
  own_agent?: boolean;
  duration_ms?: number;
  count?: number;
  picked?: number;
  standing?: number;
  findings?: number;
  verdict?: string;
  title?: string;
  issue?: string;
  lane?: string;
  sha?: string;
  subject?: string;
  decision?: string;
  number?: number;
  requirements?: number;
  criteria?: number;
  state?: string;
};

export type PaqadShipCommit = { sha: string; subject: string; own: boolean | null };

export type PaqadPrState = 'open' | 'merged' | 'closed';

export type PaqadScope = { qualified: boolean; reason: string; branch?: string | null };

export type PaqadWorkflow = {
  name: string;
  started_at: string | null;
  tokens: number | null;
  usd: number | null;
  unpriced: string[];
};

export type PaqadSignoffState =
  | 'pending'
  | 'writing'
  | 'awaiting_sign_off'
  | 'approved'
  | 'changes_requested'
  | 'skipped'
  | 'not_posted';

export type PaqadSignoff = {
  state: PaqadSignoffState;
  ref: string | null;
  posted_at: string | null;
  checked_at: string | null;
  link: string | null;
};

export type PaqadHudSnapshot = {
  display_name?: string;
  session_id: string;
  generated_at: string;
  scope: PaqadScope;
  workflow: PaqadWorkflow | null;
  active: boolean;
  route: string | null;
  lane: string | null;
  lane_stages?: string[];
  lane_reason: string | null;
  headline: PaqadHeadline;
  change: {
    dir: string | null;
    id: string | null;
    issue: string | null;
    title: string | null;
    branch: string | null;
  } | null;
  paused: Array<{ workflow: string; lane: string | null }>;
  stages: PaqadHudStage[];
  timeline: PaqadTimelineEntry[];
  table: PaqadHighTable | null;
  gates: PaqadGate[];
  gates_expected: string[];
  claims: PaqadClaim[];
  bundle_files: string[];
  flags: Array<{ id: string; text: string }>;
  rules: { recorded: boolean; applicable: number | null; loaded_at: string | null };
  findings: { rules: PaqadFindingsScan; near_copies: PaqadFindingsScan } | null;
  decisions: {
    pending: PaqadPendingDecision[];
    resolved: number;
    resolved_rows: PaqadDecidedRow[];
    elsewhere: number;
    rating: PaqadRatingDecision[];
    not_recorded: PaqadNotRecordedChoice[];
    no_choices: boolean;
  };
  last_block: PaqadLastBlock | null;
  delivery_plan: PaqadDeliveryPlan | null;
  plan: PaqadPlanProgress | null;
  ship: {
    commits: number;
    commit_decision: string | null;
    merge_commit: string | null;
    push: string | null;
    pr: string | null;
    ci: string | null;
    push_branch?: string | null;
    pr_url?: string | null;
    ci_detail?: PaqadCi | null;
    own?: PaqadCommitGroup | null;
    inherited?: PaqadCommitGroup | null;
    commit_list: PaqadShipCommit[];
    inherited_count: number;
    pr_number: number | null;
    pr_state: PaqadPrState | null;
    pr_head: string | null;
    pr_title: string | null;
    pr_files: number | null;
    pr_additions: number | null;
    pr_deletions: number | null;
    diff: { additions: number; deletions: number; partial: boolean } | null;
    files_changed: number | null;
    ci_read_at: string | null;
    all_green: boolean;
    merged: boolean;
  } | null;
  verdict: {
    word: string;
    kind: 'pass' | 'fail' | 'inconclusive';
    reasons: string[];
    at?: string;
    work_kind?: 'pass' | 'fail' | 'inconclusive';
    work_reasons?: string[];
    record_gaps?: string[];
  } | null;
  receipt: { path: string } | null;
  cost: PaqadCost | null;
  signoff?: PaqadSignoff | null;
  record_gaps?: string[];
  repairs?: PaqadRepair[];
  rung?: PaqadRung;
  verdict_stale?: true;
  start_point?: PaqadStartPoint | null;
  proof?: PaqadStageProof[];
  ledger_note?: string;
  closed_change?: { closed_at: string; word: string | null; new_commits: number };
  usage_stop?: PaqadUsageStop;
  interrupt?: PaqadInterrupt;
  estimate?: PaqadEstimate;
};

export type PaqadEstimateFigures = {
  wall_ms: number;
  tokens: number;
  usd: number;
};

export type PaqadEstimate = {
  total: { low: PaqadEstimateFigures; high: PaqadEstimateFigures };
  basis_line: string;
  lines: string[];
};

export type PaqadUsageStop = {
  error: 'rate_limit';
  change: string;
  stage: string;
  stopped_at: string;
  resets_at: string | null;
  auto_resume: boolean;
};

export type PaqadInterrupt = {
  change: string;
  stage: string;
  stopped_at: string;
};

export type PaqadStartPoint = {
  source: 'start_commit' | 'fork-point' | 'fallback-base';
  base: string | null;
  files_known: boolean;
};

export type PaqadStandDown = 'view-off' | 'not-onboarded' | 'remote' | 'disabled' | 'old-engine';

export type PaqadStatus = { on: boolean; reason: PaqadStandDown | null };

declare module 'claude-code' {
  interface PluginState {
    paqad: {
      status: PaqadStatus | null;
      snapshot: PaqadHudSnapshot | null;
      now: number;
      paneTab: PaqadPaneTab | null;
      greenSeen: string[];
      settleSeen: Record<string, number | null>;
      agentsFinished: Record<string, string[]>;
      paneOpen: boolean;
      unavailable: boolean;
      unbound: boolean;
      recordMissing: { root: string; home: string | null } | null;
      minimised: boolean;
      hidden: boolean;
      bandClosed: boolean;
      tableSeat: string | null;
      decisionOpen: string | null;
      decisionsAll: boolean;
      tableCards: Record<string, string>;
      tick: number;
      closing: boolean;
      tableSides: boolean;
      live: LiveState;
      tableSitting: TableSitting | null;
      signoffCheck: { ref: string | null; at: number } | null;
      designText: string | null;
      designCopiedAt: number | null;
      onboardPending: { ticked: string[]; allowList: boolean; npmAvailable: boolean } | null;
    };
  }
}
