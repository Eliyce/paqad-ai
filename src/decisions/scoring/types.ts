import type { SpecEdit } from '@/planning/decision-packet.js';
export type CheckAnswer = 'yes' | 'no' | 'unknown';

export const CHECK_ANSWERS: readonly CheckAnswer[] = ['yes', 'no', 'unknown'];

export const UNDO_CLASSES = ['easy', 'costly', 'cannot'] as const;
export type UndoClass = (typeof UNDO_CLASSES)[number];

export type EvidencePointer =
  | { kind: 'file'; path: string; line?: number }
  | { kind: 'rule'; rule_id: string }
  | { kind: 'doc'; path: string; section: string }
  | { kind: 'decision'; decision_id: string }
  | { kind: 'nothing_found'; search: string; scope?: string };

export interface LensRatingInput {
  lens: number;
  applicable?: boolean;
  answers?: CheckAnswer[];
  reason: string;
  short?: string;
  evidence?: EvidencePointer[];
}

export const LEFT_BEHIND_KINDS = [
  'files',
  'public_functions',
  'settings',
  'packages',
  'jobs',
] as const;
export type LeftBehindKind = (typeof LEFT_BEHIND_KINDS)[number];
export type LeftBehindCounts = Record<LeftBehindKind, number>;

export interface LeavesBehindInput {
  added?: Partial<LeftBehindCounts>;
  removed?: Partial<LeftBehindCounts>;
}

export interface OptionRatingInput {
  option_key: string;
  label?: string;
  lenses: LensRatingInput[];
  leaves_behind?: LeavesBehindInput;
  undo_class?: UndoClass;
  changed?: string;
}

export interface ReplacedOptionInput {
  option_key: string;
  why: string;
}

export interface ScoreFileInput {
  options: OptionRatingInput[];
  assumptions?: string[];
  sensitive_flags?: string[];
  replaced?: ReplacedOptionInput[];
  touches?: string[];
  plan_flags?: string[];
}

export interface LensScore {
  lens: number;
  applicable: boolean;
  score: number | null;
  answers: CheckAnswer[];
  missed: string[];
  reason: string;
  short?: string;
  evidence: EvidencePointer[];
}

export interface OptionScore {
  stars: number;
  lowest_lens: number;
  missed_checks: number;
  lenses: LensScore[];
}

export type PacketScores = Record<string, OptionScore>;

export interface PacketLeavesBehindEntry {
  added: LeftBehindCounts;
  removed: LeftBehindCounts;
  net: number;
}

export type PacketLeavesBehind = Record<string, PacketLeavesBehindEntry>;

export interface PacketUndoClass {
  class: UndoClass;
  rule: string;
  by_option?: Record<string, UndoClass>;
}

export interface HeldLens {
  option_key: string;
  lens: number;
}

export interface RetryRound {
  round: number;
  scores: PacketScores;
  changed: Record<string, string>;
  held?: HeldLens[];
  replaced?: true;
}

export interface ImprovedOption {
  option_key: string;
  label: string;
  description?: string;
  changed?: string;
  spec_edits?: SpecEdit[];
}

export interface PacketImprovement {
  status: 'waiting';
  agent?: string;
  solo?: boolean;
  options: ImprovedOption[];
  replaced: ReplacedOptionInput[];
  at: string;
}

export interface PacketIndependence {
  independent: boolean;
  reasons: string[];
}

export interface ReplacedOption {
  option_key: string;
  label: string;
  why: string;
  round: number;
  stars: number;
  scores: OptionScore;
}

export interface PacketRetries {
  count: number;
  rounds: RetryRound[];
  replaced: ReplacedOption[];
  independence?: PacketIndependence;
  improvers?: string[];
  raters?: string[];
  adjudicators?: string[];
  solo?: true;
  rated_again?: true;
  refused_without_id?: number;
}

export interface PacketSensitive {
  sensitive: boolean;
  rows: string[];
  flags: string[];
}

export interface AdjudicationFlip {
  option_key: string;
  lens: number;
  check: string;
  why: string;
}

export interface PacketAdjudication {
  status: 'done';
  agent: string;
  agent_id?: string;
  model?: string;
  flips: AdjudicationFlip[];
  at: string;
}

export interface EarlyAnswer {
  step_left: string;
  person_proven: boolean;
}

export interface ScoreCheck {
  status: 'required' | 'done';
  not_rated?: string;
  refusals?: number;
  rated_by?: string;
  lens_version?: string;
}
