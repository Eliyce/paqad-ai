import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { PATHS } from '@/core/constants/paths.js';
import { withFileLockSync } from '@/core/fs/file-lock.js';
import { appendHooksLog } from '@/core/logging/hooks-log.js';
import { isBundleClosed } from '@/feature-evidence/adoption.js';
import { rowRecordedAt } from '@/feature-evidence/envelope.js';
import { listFeatureDirs } from '@/feature-evidence/enumerate.js';
import { featureChangeKey, featureFilePath } from '@/feature-evidence/paths.js';
import {
  currentFeature,
  readFeatureStageUnit,
  resolveFeatureRef,
} from '@/feature-evidence/stage-ledger.js';
import { heartbeatAlive } from '@/health/heartbeat-files.js';
import { hudUsageStopPath, safeSessionId, writeFileAtomic } from '@/hud/files.js';
import type { SessionLedgerRow } from '@/session-ledger/ledger.js';

import {
  checkpointRefName,
  diffSinceCheckpoint,
  readCheckpoint,
  type CheckpointDiffEntry,
} from './checkpoint.js';
import { liveStageAgents } from './stage-agent-holds.js';
import { STAGE_EVIDENCE_STAGES } from './stages.js';

export const USAGE_STOP_SCHEMA = 'paqad.usage-stop/1';
export const USAGE_STOP_SUFFIX = '.usage-stop.json';
export const USAGE_LIMIT_ERROR = 'rate_limit';
export const USAGE_LIMIT_HEADLINE = 'Paused by usage limit';
export const INTERRUPT_EVENT = 'Interrupt';
export const INTERRUPT_HEADLINE = 'Interrupted';
export const CONTINUE_PROMPT = 'continue paqad';
export const CONTINUE_COMMAND = 'paqad-ai resume --continue';
export const RESET_NOT_REPORTED = 'reset time not reported';
export const AUTO_RESUME_FIRED = 'quota_auto_resume_fired';
export const AUTO_RESUME_STALE = 'quota_auto_resume_stale';
export const AUTO_RESUME_DISABLED = 'quota_auto_resume_disabled';
export const AUTO_RESUME_NOTIFICATIONS: readonly string[] = [
  AUTO_RESUME_FIRED,
  AUTO_RESUME_STALE,
  AUTO_RESUME_DISABLED,
];

const INTERRUPT_SOURCE_USER = 'user';
const INTERRUPT_SOURCES_NOT_USED: readonly unknown[] = ['session', 'system'];
const DIFF_LIST_LIMIT = 20;
const DIFF_DEADLINE_MS = 15_000;
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

export interface UsageLimitStop {
  cause: 'usage_limit';
  error: typeof USAGE_LIMIT_ERROR;
  change: string;
  stage: string;
  stopped_at: string;
  resets_at: string | null;
  auto_resume: boolean;
}

export interface InterruptStop {
  cause: 'interrupt';
  change: string;
  stage: string;
  stopped_at: string;
}

export type UsageStop = UsageLimitStop | InterruptStop;

export type ContinueSource = 'command' | 'prompt' | 'host-auto-resume';

export interface ContinueClaim {
  change: string;
  stage: string;
  session_id: string;
  at: string;
  source: ContinueSource;
  base_stage: string | null;
  missing_checkpoint: boolean;
  changed_files: number | null;
  stage_starts: number | null;
}

export interface UsageStopFile {
  schema: typeof USAGE_STOP_SCHEMA;
  stop: UsageStop | null;
  cleared_at: string | null;
  continued: ContinueClaim | null;
  pending_context: string | null;
  last_prompt_at: string | null;
}

const EMPTY_FILE: UsageStopFile = {
  schema: USAGE_STOP_SCHEMA,
  stop: null,
  cleared_at: null,
  continued: null,
  pending_context: null,
  last_prompt_at: null,
};

export type StopFailureReading =
  { kind: 'usage-limit' } | { kind: 'other-error'; error: string } | { kind: 'unreadable' };

export function readStopFailure(raw: string): StopFailureReading {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { kind: 'unreadable' };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { kind: 'unreadable' };
  const error = (parsed as Record<string, unknown>).error;
  if (typeof error !== 'string') return { kind: 'unreadable' };
  return error === USAGE_LIMIT_ERROR ? { kind: 'usage-limit' } : { kind: 'other-error', error };
}

function isoOrNull(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function readStop(value: unknown): UsageStop | null {
  if (!value || typeof value !== 'object') return null;
  const stop = value as Record<string, unknown>;
  const stoppedAt = isoOrNull(stop.stopped_at);
  if (typeof stop.change !== 'string' || typeof stop.stage !== 'string' || stoppedAt === null) {
    return null;
  }
  if (stop.cause === 'interrupt') {
    return { cause: 'interrupt', change: stop.change, stage: stop.stage, stopped_at: stoppedAt };
  }
  const usageLimit = stop.cause === undefined || stop.cause === 'usage_limit';
  if (!usageLimit || stop.error !== USAGE_LIMIT_ERROR) return null;
  return {
    cause: 'usage_limit',
    error: USAGE_LIMIT_ERROR,
    change: stop.change,
    stage: stop.stage,
    stopped_at: stoppedAt,
    resets_at: isoOrNull(stop.resets_at),
    auto_resume: stop.auto_resume === true,
  };
}

function readClaim(value: unknown): ContinueClaim | null {
  if (!value || typeof value !== 'object') return null;
  const claim = value as Record<string, unknown>;
  const at = isoOrNull(claim.at);
  if (typeof claim.change !== 'string' || typeof claim.stage !== 'string' || at === null) {
    return null;
  }
  const source =
    claim.source === 'prompt' || claim.source === 'host-auto-resume' ? claim.source : 'command';
  return {
    change: claim.change,
    stage: claim.stage,
    session_id: typeof claim.session_id === 'string' ? claim.session_id : '',
    at,
    source,
    base_stage: typeof claim.base_stage === 'string' ? claim.base_stage : null,
    missing_checkpoint: claim.missing_checkpoint === true,
    changed_files: typeof claim.changed_files === 'number' ? claim.changed_files : null,
    stage_starts:
      typeof claim.stage_starts === 'number' && Number.isInteger(claim.stage_starts)
        ? claim.stage_starts
        : null,
  };
}

export function readUsageStopFile(projectRoot: string, sessionId: string): UsageStopFile {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(hudUsageStopPath(projectRoot, sessionId), 'utf8'));
  } catch {
    return { ...EMPTY_FILE };
  }
  if (!parsed || typeof parsed !== 'object') return { ...EMPTY_FILE };
  const file = parsed as Record<string, unknown>;
  return {
    schema: USAGE_STOP_SCHEMA,
    stop: readStop(file.stop),
    cleared_at: isoOrNull(file.cleared_at),
    continued: readClaim(file.continued),
    pending_context: typeof file.pending_context === 'string' ? file.pending_context : null,
    last_prompt_at: isoOrNull(file.last_prompt_at),
  };
}

function writeUsageStopFile(projectRoot: string, sessionId: string, file: UsageStopFile): void {
  writeFileAtomic(hudUsageStopPath(projectRoot, sessionId), `${JSON.stringify(file, null, 2)}\n`);
}

function withUsageStopLock<T>(projectRoot: string, sessionId: string, fn: () => T): T {
  const path = hudUsageStopPath(projectRoot, sessionId);
  mkdirSync(dirname(path), { recursive: true });
  return withFileLockSync(`${path}.lock`, fn, { timeoutMs: 5_000 });
}

function withContinueLock<T>(projectRoot: string, change: string, fn: () => T): T {
  const dir = join(projectRoot, PATHS.HUD_DIR);
  mkdirSync(dir, { recursive: true });
  return withFileLockSync(join(dir, `${safeSessionId(change)}.continue.lock`), fn, {
    timeoutMs: 5_000,
  });
}

function usageStopSessions(projectRoot: string): string[] {
  let names: string[];
  try {
    names = readdirSync(join(projectRoot, PATHS.HUD_DIR));
  } catch {
    return [];
  }
  return names
    .filter((name) => name.endsWith(USAGE_STOP_SUFFIX))
    .map((name) => name.slice(0, -USAGE_STOP_SUFFIX.length))
    .sort();
}

function latestClaimOf(projectRoot: string, change: string, stage: string): ContinueClaim | null {
  let latest: ContinueClaim | null = null;
  for (const sessionId of usageStopSessions(projectRoot)) {
    const claim = readUsageStopFile(projectRoot, sessionId).continued;
    if (!claim || claim.change !== change || claim.stage !== stage) continue;
    if (latest === null || Date.parse(claim.at) > Date.parse(latest.at)) latest = claim;
  }
  return latest;
}

function latestStopOf(projectRoot: string, change: string, stage: string): UsageStop | null {
  let latest: UsageStop | null = null;
  for (const sessionId of usageStopSessions(projectRoot)) {
    const stop = readUsageStopFile(projectRoot, sessionId).stop;
    if (!stop || stop.change !== change || stop.stage !== stage) continue;
    if (latest === null || Date.parse(stop.stopped_at) > Date.parse(latest.stopped_at)) {
      latest = stop;
    }
  }
  return latest;
}

function stageStarts(rows: readonly StageRow[], stage: string): number {
  return rows.filter((row) => row.kind === 'stage_start' && row.stage === stage).length;
}

function clearedThisRun(projectRoot: string, change: string, stage: string, starts: number) {
  for (const sessionId of usageStopSessions(projectRoot)) {
    const claim = readUsageStopFile(projectRoot, sessionId).continued;
    if (claim?.change === change && claim.stage === stage && claim.stage_starts === starts) {
      return true;
    }
  }
  return false;
}

export function logUsageStop(projectRoot: string, line: string): void {
  appendHooksLog(projectRoot, `usage-limit-stop: ${line}`);
}

type StageRow = Record<string, unknown>;

function stageOf(row: StageRow): string | null {
  return typeof row.stage === 'string' ? row.stage : null;
}

function finishedEnd(row: StageRow): boolean {
  return row.kind === 'stage_end' && row.event_status !== 'failed';
}

export function interruptedStage(rows: readonly StageRow[]): string | null {
  const open = new Map<string, number>();
  rows.forEach((row, index) => {
    const stage = stageOf(row);
    if (stage === null) return;
    if (row.kind === 'stage_start') open.set(stage, index);
    if (row.kind === 'stage_end') open.delete(stage);
  });
  let latest: { stage: string; index: number } | null = null;
  for (const [stage, index] of open) {
    if (latest === null || index > latest.index) latest = { stage, index };
  }
  return latest?.stage ?? null;
}

export function finishedStages(rows: readonly StageRow[], interrupted: string | null): string[] {
  const done = new Set<string>();
  for (const row of rows) {
    const stage = stageOf(row);
    if (stage !== null && finishedEnd(row) && stage !== interrupted) done.add(stage);
  }
  return STAGE_EVIDENCE_STAGES.filter((stage) => done.has(stage));
}

function stageRank(stage: string): number {
  const rank = STAGE_EVIDENCE_STAGES.indexOf(stage);
  return rank === -1 ? Number.MAX_SAFE_INTEGER : rank;
}

function lastEndRow(rows: readonly StageRow[], stage: string): StageRow | undefined {
  return [...rows].reverse().find((row) => finishedEnd(row) && row.stage === stage);
}

function stageEndedAfter(rows: readonly StageRow[], stage: string, at: string): boolean {
  const since = Date.parse(at);
  return rows.some((row) => {
    if (row.kind !== 'stage_end' || row.stage !== stage) return false;
    const recorded = Date.parse(String(rowRecordedAt(row)));
    return Number.isFinite(recorded) && recorded >= since;
  });
}

function stageStartedAfter(rows: readonly StageRow[], stage: string, at: string): boolean {
  const since = Date.parse(at);
  return rows.some((row) => {
    if (row.kind !== 'stage_start' || row.stage !== stage) return false;
    const recorded = Date.parse(String(rowRecordedAt(row)));
    return Number.isFinite(recorded) && recorded > since;
  });
}

export type RecordStopOutcome =
  | { recorded: true; stop: UsageStop }
  | {
      recorded: false;
      reason: StopDropReason | 'no-open-change' | 'no-running-stage' | 'stage-agent-live';
    };

type StopDropReason = 'already-recorded' | 'older-than-clear' | 'older-than-prompt';

export interface RecordStopInput {
  cause?: UsageStop['cause'];
  at?: Date;
  resetsAt?: string | null;
  autoResume?: boolean;
}

function atOrBefore(at: Date, mark: string | null): boolean {
  return mark !== null && at.getTime() <= Date.parse(mark);
}

function stopOfStage(file: UsageStopFile, change: string, stage: string): UsageStop | null {
  return file.stop?.change === change && file.stop.stage === stage ? file.stop : null;
}

function interruptDropReason(
  file: UsageStopFile,
  held: UsageStop | null,
  at: Date,
): StopDropReason | null {
  if (atOrBefore(at, file.last_prompt_at)) return 'older-than-prompt';
  if (atOrBefore(at, file.cleared_at)) return 'older-than-clear';
  if (held === null) return null;
  const promptedSince =
    file.last_prompt_at !== null && Date.parse(file.last_prompt_at) > Date.parse(held.stopped_at);
  return promptedSince ? null : 'already-recorded';
}

function interruptedAfter(stop: UsageStop | null, clearedAt: string): boolean {
  return stop?.cause === 'interrupt' && Date.parse(stop.stopped_at) > Date.parse(clearedAt);
}

function releaseClaims(projectRoot: string, change: string, stage: string, at: Date): void {
  const releases = (claim: ContinueClaim | null) =>
    claim?.change === change && claim.stage === stage && Date.parse(claim.at) < at.getTime();
  for (const sessionId of usageStopSessions(projectRoot)) {
    if (!releases(readUsageStopFile(projectRoot, sessionId).continued)) continue;
    withUsageStopLock(projectRoot, sessionId, () => {
      const file = readUsageStopFile(projectRoot, sessionId);
      if (releases(file.continued)) {
        writeUsageStopFile(projectRoot, sessionId, { ...file, continued: null });
      }
    });
  }
}

export function recordUsageStop(
  projectRoot: string,
  sessionId: string,
  input: RecordStopInput = {},
): RecordStopOutcome {
  const at = input.at ?? new Date();
  const dirName = currentFeature(projectRoot, sessionId);
  if (dirName === null) return { recorded: false, reason: 'no-open-change' };
  const rows = readFeatureStageUnit(projectRoot, dirName);
  const stage = interruptedStage(rows);
  if (stage === null) return { recorded: false, reason: 'no-running-stage' };
  const change = featureChangeKey(dirName);
  const interrupt = input.cause === 'interrupt';
  if (interrupt && liveStageAgents(rows).length > 0) {
    releaseClaims(projectRoot, change, stage, at);
    return { recorded: false, reason: 'stage-agent-live' };
  }
  const starts = stageStarts(rows, stage);
  const limitDropReason = (file: UsageStopFile, held: UsageStop | null): StopDropReason | null => {
    if (held?.cause === 'usage_limit') return 'already-recorded';
    const cleared =
      atOrBefore(at, file.cleared_at) || clearedThisRun(projectRoot, change, stage, starts);
    return cleared ? 'older-than-clear' : null;
  };
  const outcome = withUsageStopLock(projectRoot, sessionId, (): RecordStopOutcome => {
    const file = readUsageStopFile(projectRoot, sessionId);
    const held = stopOfStage(file, change, stage);
    const reason = interrupt ? interruptDropReason(file, held, at) : limitDropReason(file, held);
    if (reason !== null) return { recorded: false, reason };
    const where = { change, stage, stopped_at: at.toISOString() };
    const stop: UsageStop = interrupt
      ? { cause: 'interrupt', ...where }
      : {
          cause: 'usage_limit',
          error: USAGE_LIMIT_ERROR,
          ...where,
          resets_at: isoOrNull(input.resetsAt ?? null),
          auto_resume: input.autoResume !== false,
        };
    writeUsageStopFile(projectRoot, sessionId, { ...file, stop, pending_context: null });
    return { recorded: true, stop };
  });
  if (interrupt) releaseClaims(projectRoot, change, stage, at);
  return outcome;
}

export function markAutoResumeOff(projectRoot: string, sessionId: string): boolean {
  return withUsageStopLock(projectRoot, sessionId, () => {
    const file = readUsageStopFile(projectRoot, sessionId);
    if (file.stop?.cause !== 'usage_limit' || !file.stop.auto_resume) return false;
    writeUsageStopFile(projectRoot, sessionId, {
      ...file,
      stop: { ...file.stop, auto_resume: false },
    });
    return true;
  });
}

function recordPrompt(
  projectRoot: string,
  sessionId: string,
  prompt: string,
  at: Date,
): string | null {
  const changeOpen = currentFeature(projectRoot, sessionId) !== null;
  return withUsageStopLock(projectRoot, sessionId, () => {
    const file = readUsageStopFile(projectRoot, sessionId);
    const clears =
      file.stop?.cause === 'interrupt' &&
      !isContinuePrompt(prompt) &&
      Date.parse(file.stop.stopped_at) <= at.getTime();
    if (!changeOpen && !clears && file.pending_context === null) return null;
    writeUsageStopFile(projectRoot, sessionId, {
      ...file,
      stop: clears ? null : file.stop,
      pending_context: null,
      last_prompt_at: atOrBefore(at, file.last_prompt_at) ? file.last_prompt_at : at.toISOString(),
    });
    return file.pending_context;
  });
}

function interruptShown(
  projectRoot: string,
  dirName: string,
  rows: readonly StageRow[],
  stop: InterruptStop,
): boolean {
  return (
    !isBundleClosed(projectRoot, dirName) &&
    !stageEndedAfter(rows, stop.stage, stop.stopped_at) &&
    !stageStartedAfter(rows, stop.stage, stop.stopped_at)
  );
}

export function usageStopMayShow(projectRoot: string, sessionId: string, stop: UsageStop): boolean {
  if (stop.cause !== 'interrupt') return true;
  const dirName = resolveFeatureRef(projectRoot, sessionId, stop.change);
  if (dirName === null || featureChangeKey(dirName) !== stop.change) return false;
  return interruptShown(projectRoot, dirName, readFeatureStageUnit(projectRoot, dirName), stop);
}

export function shownUsageStop(
  projectRoot: string,
  sessionId: string,
  dirName: string,
  rows: readonly StageRow[],
): UsageStop | null {
  const stop = readUsageStopFile(projectRoot, sessionId).stop;
  if (!stop || stop.change !== featureChangeKey(dirName)) return null;
  if (stop.cause === 'interrupt') {
    return interruptShown(projectRoot, dirName, rows, stop) ? stop : null;
  }
  if (stageEndedAfter(rows, stop.stage, stop.stopped_at)) return null;
  return stop;
}

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

export function formatResetTime(resetsAt: string, now: Date): string {
  const at = new Date(resetsAt);
  const clock = `${pad(at.getHours())}:${pad(at.getMinutes())}`;
  const sameDay =
    at.getFullYear() === now.getFullYear() &&
    at.getMonth() === now.getMonth() &&
    at.getDate() === now.getDate();
  return sameDay ? clock : `${WEEKDAYS[at.getDay()]} ${clock}`;
}

export function stageWords(stage: string): string {
  return stage.replace(/_/g, ' ');
}

export function usageStopHeadline(stop: UsageStop): string {
  return stop.cause === 'interrupt' ? INTERRUPT_HEADLINE : USAGE_LIMIT_HEADLINE;
}

export function usageStopNote(stop: UsageStop, now: Date): string {
  const action = `say "${CONTINUE_PROMPT}"`;
  const at = `at ${stageWords(stop.stage)}`;
  if (stop.cause === 'interrupt') return `${at} · ${action}`;
  if (stop.resets_at === null) return `${at} · ${RESET_NOT_REPORTED} · ${action}`;
  const when = formatResetTime(stop.resets_at, now);
  if (stop.auto_resume) return `${at} · continues on its own at ${when} · or ${action}`;
  return `${at} · can continue at ${when} · ${action}`;
}

export function usageStopSentence(stop: UsageStop, now: Date): string {
  return `${usageStopHeadline(stop)} ${usageStopNote(stop, now)}`;
}

export type ContinueStatus =
  'continued' | 'interrupted' | 'already-resumed' | 'nothing-to-continue' | 'closed' | 'no-change';

export interface ContinueFile {
  path: string;
  present: boolean;
  frozen: boolean | null;
  sha256: string | null;
}

export interface ContinuePrevious {
  stage: string;
  ref: string;
  checkpoint: string | null;
  missing: boolean;
}

export interface ContinueOutcome {
  status: ContinueStatus;
  dir: string | null;
  change: string | null;
  stage: string | null;
  finished: string[];
  previous: ContinuePrevious | null;
  diff: CheckpointDiffEntry[] | null;
  spec: ContinueFile | null;
  plan: ContinueFile | null;
  resets_at: string | null;
  early: boolean;
  lines: string[];
  context: string | null;
}

export interface ContinueInput {
  sessionId: string;
  source: ContinueSource;
  feature?: string;
  now?: () => Date;
  startedAt?: Date;
  stash?: boolean;
}

function readBundleFile(projectRoot: string, dirName: string, which: 'specification' | 'plan') {
  const path = featureFilePath(dirName, which);
  let raw: string;
  try {
    raw = readFileSync(join(projectRoot, path), 'utf8');
  } catch {
    return { path, present: false, frozen: null, sha256: null };
  }
  let frozen: boolean | null = null;
  if (which === 'specification') {
    try {
      frozen = Boolean((JSON.parse(raw) as { frozen?: unknown }).frozen);
    } catch {
      frozen = false;
    }
  }
  return { path, present: true, frozen, sha256: createHash('sha256').update(raw).digest('hex') };
}

function previousStage(
  projectRoot: string,
  rows: readonly StageRow[],
  change: string,
  stage: string,
  finished: readonly string[],
): ContinuePrevious | null {
  const rank = stageRank(stage);
  const before = finished.filter((done) => stageRank(done) < rank);
  const prev = before[before.length - 1];
  if (prev === undefined) return null;
  const ref = checkpointRefName(change, prev);
  const row = lastEndRow(rows, prev);
  const recorded = typeof row?.checkpoint === 'string' ? row.checkpoint : null;
  const onDisk = readCheckpoint(projectRoot, change, prev);
  const checkpoint = recorded !== null && onDisk === recorded ? recorded : null;
  return { stage: prev, ref, checkpoint, missing: checkpoint === null };
}

function emptyOutcome(status: ContinueStatus, lines: string[]): ContinueOutcome {
  return {
    status,
    dir: null,
    change: null,
    stage: null,
    finished: [],
    previous: null,
    diff: null,
    spec: null,
    plan: null,
    resets_at: null,
    early: false,
    lines,
    context: null,
  };
}

function alreadyResumed(
  projectRoot: string,
  rows: readonly StageRow[],
  change: string,
  stage: string,
  now: Date,
): boolean {
  const claim = latestClaimOf(projectRoot, change, stage);
  if (!claim) return false;
  const stop = latestStopOf(projectRoot, change, stage);
  if (stop && Date.parse(stop.stopped_at) > Date.parse(claim.at)) return false;
  if (stageStartedAfter(rows, stage, claim.at) && claim.session_id !== '') {
    return heartbeatAlive(projectRoot, claim.session_id, now.getTime());
  }
  return true;
}

function diffLines(diff: readonly CheckpointDiffEntry[]): string[] {
  const shown = diff.slice(0, DIFF_LIST_LIMIT).map((entry) => `  ${entry.status} ${entry.path}`);
  if (diff.length > DIFF_LIST_LIMIT) shown.push(`  and ${diff.length - DIFF_LIST_LIMIT} more`);
  return shown;
}

type DescribedOutcome = Omit<ContinueOutcome, 'lines' | 'context' | 'spec' | 'plan'> & {
  spec: ContinueFile;
  plan: ContinueFile;
};

function liveAgentLines(rows: readonly SessionLedgerRow[], sessionId: string): string[] {
  const names = liveStageAgents(rows)
    .filter((live) => live.sessionId === sessionId)
    .map((live) => [live.agentId, live.agent, live.stage].find((name) => name !== null));
  if (names.length === 0) return [];
  return [
    `First check whether stage agent ${names.join(', ')} of this session still runs. If it does, wait for it. Otherwise resume it, and dispatch a new one only when the host reports it gone.`,
  ];
}

function describe(outcome: DescribedOutcome, now: Date, liveAgents: readonly string[]): string[] {
  const stage = stageWords(outcome.stage!);
  const lines = [
    `Continue ${outcome.dir}: restart ${stage} on the working tree as it is.`,
    ...liveAgents,
  ];
  lines.push(
    outcome.finished.length > 0
      ? `Finished stages, not run again: ${outcome.finished.map(stageWords).join(', ')}.`
      : `${stage} is the first stage, so there is no earlier checkpoint.`,
  );
  const previous = outcome.previous;
  if (previous?.missing) {
    lines.push(
      `The ${stageWords(previous.stage)} checkpoint ${previous.ref} is missing (pruned, removed or never written), so there is no diff: the stage restarts on the current tree.`,
    );
  } else if (previous && outcome.diff !== null) {
    const count = outcome.diff.length;
    lines.push(
      count === 0
        ? `No file differs from the ${stageWords(previous.stage)} checkpoint ${previous.checkpoint!.slice(0, 12)}.`
        : `${count} file${count === 1 ? '' : 's'} differ from the ${stageWords(previous.stage)} checkpoint ${previous.checkpoint!.slice(0, 12)}; they are kept as they are:`,
    );
    lines.push(...diffLines(outcome.diff));
  } else if (previous) {
    lines.push(
      `paqad could not read the diff from the ${stageWords(previous.stage)} checkpoint; the stage restarts on the current tree.`,
    );
  }
  for (const file of [outcome.spec, outcome.plan]) {
    lines.push(
      file.present
        ? `Re-read ${file.path}${file.frozen === false ? ' (not frozen)' : ''} before the stage starts.`
        : `${file.path} is missing.`,
    );
  }
  if (outcome.early && outcome.resets_at) {
    lines.push(
      `The usage limit resets at ${formatResetTime(outcome.resets_at, now)}; continuing now may stop again.`,
    );
  }
  lines.push('paqad restored no file; your edits stay as they are.');
  return lines;
}

function contextFor(
  lines: readonly string[],
  stage: string,
  liveAgents: readonly string[],
): string {
  const onlyWhen =
    liveAgents.length > 0
      ? ' only when it has not ended and no stage agent named above still runs it or can be resumed for it'
      : '';
  return [
    `[paqad] Continue after a stop. ${lines[0]}`,
    ...lines.slice(1).map((line) => (line.startsWith('  ') ? line : `[paqad] ${line}`)),
    `[paqad] Run the ${stageWords(stage)} stage again (its stage begin, then its stage agent)${onlyWhen}; do not run a finished stage again.`,
  ].join('\n');
}

export function continueLane(projectRoot: string, input: ContinueInput): ContinueOutcome {
  const now = (input.now ?? (() => new Date()))();
  const { sessionId } = input;
  const dirName = input.feature
    ? resolveFeatureRef(projectRoot, sessionId, input.feature)
    : (currentFeature(projectRoot, sessionId) ??
      stoppedChangeDir(projectRoot, sessionId) ??
      inferInterruptedLane(projectRoot, now.getTime())?.dir ??
      null);
  if (!dirName) {
    return emptyOutcome('no-change', ['No open change to continue in this session.']);
  }
  const change = featureChangeKey(dirName);
  if (isBundleClosed(projectRoot, dirName)) {
    return {
      ...emptyOutcome('closed', [`${dirName} is already closed; there is nothing to continue.`]),
      dir: dirName,
      change,
    };
  }
  const rows = readFeatureStageUnit(projectRoot, dirName);
  const stage = interruptedStage(rows);
  if (stage === null) {
    return {
      ...emptyOutcome('nothing-to-continue', [
        `No stage of ${dirName} is interrupted; there is nothing to continue.`,
      ]),
      dir: dirName,
      change,
    };
  }
  const already = (): ContinueOutcome => ({
    ...emptyOutcome('already-resumed', [
      `${stageWords(stage)} of ${dirName} is already resumed; paqad started no second run.`,
    ]),
    dir: dirName,
    change,
    stage,
  });
  if (alreadyResumed(projectRoot, rows, change, stage, now)) return already();
  const interruptedAgain: ContinueOutcome = {
    ...emptyOutcome('interrupted', [
      `${stageWords(stage)} of ${dirName} was interrupted again. Say "${CONTINUE_PROMPT}" to restart it.`,
    ]),
    dir: dirName,
    change,
    stage,
  };
  const finished = finishedStages(rows, stage);
  const previous = previousStage(projectRoot, rows, change, stage, finished);
  const diff =
    previous && !previous.missing
      ? diffSinceCheckpoint(projectRoot, previous.checkpoint!, DIFF_DEADLINE_MS)
      : null;
  const plan = {
    status: 'continued' as const,
    dir: dirName,
    change,
    stage,
    finished,
    previous,
    diff,
    spec: readBundleFile(projectRoot, dirName, 'specification'),
    plan: readBundleFile(projectRoot, dirName, 'plan'),
  };
  const claimed = withContinueLock(projectRoot, change, () => {
    if (alreadyResumed(projectRoot, rows, change, stage, now)) return null;
    const stop = latestStopOf(projectRoot, change, stage);
    const resetsAt = stop?.cause === 'usage_limit' ? stop.resets_at : null;
    const outcome = {
      ...plan,
      resets_at: resetsAt,
      early: resetsAt !== null && now.getTime() < Date.parse(resetsAt),
    };
    const liveAgents = liveAgentLines(rows, sessionId);
    const lines = describe(outcome, now, liveAgents);
    const context = contextFor(lines, stage, liveAgents);
    const clearedAt = (input.startedAt ?? now).toISOString();
    for (const other of usageStopSessions(projectRoot)) {
      if (other === safeSessionId(sessionId)) continue;
      clearStopOf(projectRoot, other, change, stage, clearedAt);
    }
    const interrupted = withUsageStopLock(projectRoot, sessionId, () => {
      const file = readUsageStopFile(projectRoot, sessionId);
      const released = interruptedAfter(latestStopOf(projectRoot, change, stage), clearedAt);
      const stash = input.source === 'host-auto-resume' || input.stash === true;
      writeUsageStopFile(projectRoot, sessionId, {
        ...file,
        stop: interruptedAfter(file.stop, clearedAt) ? file.stop : null,
        cleared_at: clearedAt,
        continued: released
          ? null
          : {
              change,
              stage,
              session_id: sessionId,
              at: clearedAt,
              source: input.source,
              base_stage: previous?.stage ?? null,
              missing_checkpoint: previous?.missing === true,
              changed_files: diff?.length ?? null,
              stage_starts: stageStarts(rows, stage),
            },
        pending_context: stash && !released ? context : null,
      });
      return released;
    });
    return interrupted ? interruptedAgain : { ...outcome, lines, context };
  });
  if (claimed === null) return already();
  if (claimed === interruptedAgain) {
    logUsageStop(
      projectRoot,
      `not continued ${change}/${stage} (${input.source}); a newer interrupt is kept`,
    );
    return claimed;
  }
  logUsageStop(
    projectRoot,
    `continued ${change}/${stage} (${input.source}); previous checkpoint ${previous ? (previous.missing ? 'missing' : previous.checkpoint) : 'none'}`,
  );
  return claimed;
}

function clearStopOf(
  projectRoot: string,
  sessionId: string,
  change: string,
  stage: string,
  clearedAt: string,
): void {
  const clears = (file: UsageStopFile) => {
    const stop = stopOfStage(file, change, stage);
    return stop !== null && !interruptedAfter(stop, clearedAt);
  };
  if (!clears(readUsageStopFile(projectRoot, sessionId))) return;
  withUsageStopLock(projectRoot, sessionId, () => {
    const file = readUsageStopFile(projectRoot, sessionId);
    if (!clears(file)) return;
    writeUsageStopFile(projectRoot, sessionId, { ...file, stop: null, cleared_at: clearedAt });
  });
}

export function continueTimelineNote(claim: ContinueClaim): string {
  const base = claim.base_stage === null ? null : stageWords(claim.base_stage);
  if (base === null) return 'Continued after a stop from the first stage';
  if (claim.missing_checkpoint) {
    return `Continued after a stop · the ${base} checkpoint is missing, so no diff`;
  }
  if (claim.changed_files === null) return `Continued after a stop from the ${base} checkpoint`;
  const count = claim.changed_files;
  return `Continued after a stop · ${count} file${count === 1 ? '' : 's'} differ from the ${base} checkpoint`;
}

export function shownContinue(
  projectRoot: string,
  sessionId: string,
  dirName: string,
): ContinueClaim | null {
  const claim = readUsageStopFile(projectRoot, sessionId).continued;
  return claim && claim.change === featureChangeKey(dirName) ? claim : null;
}

function stoppedChangeDir(projectRoot: string, sessionId: string): string | null {
  const stop = readUsageStopFile(projectRoot, sessionId).stop;
  return stop ? resolveFeatureRef(projectRoot, sessionId, stop.change) : null;
}

export function isContinuePrompt(prompt: string): boolean {
  return /^\s*continue\s+paqad\s*[.!]?\s*$/i.test(prompt);
}

export type UsageHookAction =
  | 'recorded'
  | 'not-recorded'
  | 'not-a-usage-limit'
  | 'auto-resume-off'
  | 'continued'
  | 'not-continued'
  | 'ignored';

export interface UsageHookResult {
  action: UsageHookAction;
  detail: string | null;
}

function handleInterrupt(
  projectRoot: string,
  sessionId: string,
  source: unknown,
  at: Date,
): UsageHookResult {
  if (source !== INTERRUPT_SOURCE_USER) {
    if (!INTERRUPT_SOURCES_NOT_USED.includes(source)) {
      logUsageStop(projectRoot, 'interrupt not used: its source is missing or not known');
    }
    return { action: 'ignored', detail: null };
  }
  const outcome = recordUsageStop(projectRoot, sessionId, { cause: 'interrupt', at });
  if (!outcome.recorded) return { action: 'not-recorded', detail: outcome.reason };
  const where = `${outcome.stop.change}/${outcome.stop.stage}`;
  logUsageStop(projectRoot, `interrupt recorded ${where}`);
  return { action: 'recorded', detail: where };
}

export function handleUsageHook(
  projectRoot: string,
  raw: string,
  at: Date = new Date(),
): UsageHookResult {
  let payload: Record<string, unknown> | null = null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      payload = parsed as Record<string, unknown>;
    }
  } catch {}
  if (payload === null) {
    logUsageStop(projectRoot, 'hook input not used: it could not be read');
    return { action: 'ignored', detail: null };
  }
  const sessionId = typeof payload.session_id === 'string' ? payload.session_id.trim() : '';
  if (sessionId === '') return { action: 'ignored', detail: null };
  const event = payload.hook_event_name;
  if (event === INTERRUPT_EVENT) return handleInterrupt(projectRoot, sessionId, payload.source, at);
  if (event === 'StopFailure') {
    const reading = readStopFailure(raw);
    if (reading.kind !== 'usage-limit') {
      return {
        action: 'not-a-usage-limit',
        detail: reading.kind === 'other-error' ? reading.error.slice(0, 40) : null,
      };
    }
    const outcome = recordUsageStop(projectRoot, sessionId, { at });
    if (outcome.recorded) {
      logUsageStop(projectRoot, `stop recorded ${outcome.stop.change}/${outcome.stop.stage}`);
      return { action: 'recorded', detail: `${outcome.stop.change}/${outcome.stop.stage}` };
    }
    return { action: 'not-recorded', detail: outcome.reason };
  }
  if (event === 'Notification') {
    const type = payload.notification_type;
    if (readUsageStopFile(projectRoot, sessionId).stop?.cause === 'interrupt') {
      return { action: 'ignored', detail: null };
    }
    if (type === AUTO_RESUME_STALE || type === AUTO_RESUME_DISABLED) {
      return markAutoResumeOff(projectRoot, sessionId)
        ? { action: 'auto-resume-off', detail: type }
        : { action: 'ignored', detail: type };
    }
    if (type === AUTO_RESUME_FIRED) {
      const outcome = continueLane(projectRoot, {
        sessionId,
        source: 'host-auto-resume',
        now: () => at,
      });
      return outcome.status === 'continued'
        ? { action: 'continued', detail: `${outcome.change}/${outcome.stage}` }
        : { action: 'not-continued', detail: outcome.status };
    }
  }
  return { action: 'ignored', detail: null };
}

export function promptContinueContext(
  projectRoot: string,
  sessionId: string,
  prompt: string,
  at: Date = new Date(),
): string | null {
  const pending = recordPrompt(projectRoot, sessionId, prompt, at);
  if (pending !== null) return pending;
  if (!isContinuePrompt(prompt)) return null;
  const outcome = continueLane(projectRoot, { sessionId, source: 'prompt', startedAt: at });
  return outcome.context ?? outcome.lines.map((line) => `[paqad] ${line}`).join('\n');
}

export function latestUsageStop(projectRoot: string): UsageStop | null {
  let latest: UsageStop | null = null;
  for (const sessionId of usageStopSessions(projectRoot)) {
    const stop = readUsageStopFile(projectRoot, sessionId).stop;
    if (stop === null || (latest !== null && stop.stopped_at <= latest.stopped_at)) continue;
    if (usageStopMayShow(projectRoot, sessionId, stop)) latest = stop;
  }
  return latest;
}

const INFER_SCAN_LIMIT = 20;

export interface InterruptedLane {
  dir: string;
  change: string;
  stage: string;
  session_id: string;
  checkpoint: { stage: string; commit: string } | null;
}

function startedBy(rows: readonly StageRow[], stage: string): string {
  const start = [...rows]
    .reverse()
    .find((row) => row.kind === 'stage_start' && row.stage === stage);
  return String(start!.session_id);
}

function lastCheckpoint(
  projectRoot: string,
  rows: readonly StageRow[],
  change: string,
): { stage: string; commit: string } | null {
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows[index]!;
    const stage = stageOf(row);
    if (!finishedEnd(row) || stage === null || typeof row.checkpoint !== 'string') continue;
    if (readCheckpoint(projectRoot, change, stage) === row.checkpoint) {
      return { stage, commit: row.checkpoint };
    }
  }
  return null;
}

export function inferInterruptedLane(
  projectRoot: string,
  now: number = Date.now(),
): InterruptedLane | null {
  const dirs = listFeatureDirs(projectRoot)
    .map((dir) => ({ dir, ulid: featureChangeKey(dir) }))
    .sort((a, b) => Number(a.ulid < b.ulid) - Number(a.ulid > b.ulid))
    .slice(0, INFER_SCAN_LIMIT);
  for (const { dir } of dirs) {
    if (isBundleClosed(projectRoot, dir)) continue;
    const rows = readFeatureStageUnit(projectRoot, dir) as StageRow[];
    const stage = interruptedStage(rows);
    if (stage === null) continue;
    const sessionId = startedBy(rows, stage);
    if (heartbeatAlive(projectRoot, sessionId, now)) continue;
    const change = featureChangeKey(dir);
    return {
      dir,
      change,
      stage,
      session_id: sessionId,
      checkpoint: lastCheckpoint(projectRoot, rows, change),
    };
  }
  return null;
}

export function interruptedLaneSentence(lane: InterruptedLane): string {
  const where = `${lane.dir} stopped at ${stageWords(lane.stage)} and its session is gone`;
  const from = lane.checkpoint
    ? `the last checkpoint is ${stageWords(lane.checkpoint.stage)} (${lane.checkpoint.commit.slice(0, 12)})`
    : 'there is no checkpoint yet, so the stage restarts on the working tree as it is';
  return `${where}; ${from}. Say "${CONTINUE_PROMPT}", or run \`${CONTINUE_COMMAND} --feature ${lane.dir}\`.`;
}

export function usageStopSessionStartText(
  projectRoot: string,
  now: Date = new Date(),
): string | null {
  const stop = latestUsageStop(projectRoot);
  if (stop) return `[paqad] ${usageStopSentence(stop, now)}, or run \`${CONTINUE_COMMAND}\`.`;
  const lane = inferInterruptedLane(projectRoot, now.getTime());
  return lane ? `[paqad] ${interruptedLaneSentence(lane)}` : null;
}
