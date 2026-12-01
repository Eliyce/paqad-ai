import { DEFAULT_AGENT_PREFIX } from '@/bundle/config.js';
import { canonicalAgentName } from '@/bundle/current.js';
import {
  appendEvent as appendJourneyEvent,
  readEvents as readJourneyEvents,
} from '@/onboarding/journey/events.js';
import { currentStage as currentJourneyStage } from '@/onboarding/journey/fold.js';
import { readRun as readJourneyRun } from '@/onboarding/journey/run-store.js';
import { statusLine } from '@/onboarding/journey/stages.js';
import {
  CHECKS_RUNNING_CEILING_MS,
  liveChecksRunningMarker,
  type ChecksMarkerProbe,
} from '@/checks/running-marker.js';
import { rowRecordedAt } from '@/feature-evidence/envelope.js';
import { readContractDecisions } from '@/decisions/authoring.js';
import { heldInFlightOnBranch, isBundleClosed } from '@/feature-evidence/adoption.js';
import { featureChangeKey } from '@/feature-evidence/paths.js';
import {
  appendFeatureStageRow,
  currentFeature,
  foldFeature,
  readFeatureStageUnit,
} from '@/feature-evidence/stage-ledger.js';
import type { SessionLedgerRow } from '@/session-ledger/ledger.js';
import { resolveSessionId } from '@/rag-ledger/session.js';
import { stripPluginAgentNamespace } from '@/stage-isolation/stage-agents.js';

import { stageIsOpen, stagesWithKind } from './live-writer.js';
import { deadSlices, developmentEnded, droppedSlices, runningSlices } from './slices.js';
import { liveStageAgents, STAGE_AGENT_SESSION_RELEASE } from './stage-agent-holds.js';
import { COMPLETION_DEFERRED_KIND, RECORD_REPAIR_KIND } from './types.js';

const AGENT_TYPE_FIELDS = ['agent_type', 'agentType', 'subagent_type', 'subagentType'] as const;

const TASK_KINDS: ReadonlySet<string> = new Set([
  'subagent',
  'agent',
  'task',
  'local_agent',
  'remote_agent',
  'bash',
  'local_bash',
  'shell',
]);

const FINISHED_TASK_STATUSES: ReadonlySet<string> = new Set([
  'completed',
  'failed',
  'killed',
  'stopped',
  'cancelled',
  'canceled',
]);

function agentTypeOf(task: unknown): string | undefined {
  if (!task || typeof task !== 'object') {
    return undefined;
  }
  const record = task as Record<string, unknown>;
  for (const field of AGENT_TYPE_FIELDS) {
    const value = record[field];
    if (typeof value === 'string' && value.trim() !== '') {
      return stripPluginAgentNamespace(value.trim());
    }
  }
  const kind = record.type;
  if (typeof kind === 'string' && kind.trim() !== '' && !TASK_KINDS.has(kind.trim())) {
    return stripPluginAgentNamespace(kind.trim());
  }
  return undefined;
}

function taskIsFinished(task: unknown): boolean {
  if (!task || typeof task !== 'object') {
    return false;
  }
  const status = (task as Record<string, unknown>).status;
  return typeof status === 'string' && FINISHED_TASK_STATUSES.has(status.trim().toLowerCase());
}

function runningTasks(tasks: readonly unknown[]): unknown[] {
  return tasks.filter((task) => !taskIsFinished(task));
}

export function stageAgentTaskCount(tasks: readonly unknown[]): number {
  return runningTasks(tasks).filter((task) =>
    canonicalAgentName(agentTypeOf(task) ?? '').startsWith(DEFAULT_AGENT_PREFIX),
  ).length;
}

export function tasksCarryAgentType(tasks: readonly unknown[]): boolean {
  return runningTasks(tasks).some((task) => agentTypeOf(task) !== undefined);
}

export {
  liveStageAgents,
  STAGE_AGENT_SESSION_RELEASE,
  type LiveStageAgent,
} from './stage-agent-holds.js';

const NEW_HOST_SESSION_SOURCES: ReadonlySet<string> = new Set(['startup', 'resume']);

export function hostProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export function releaseStageAgentsAtSessionStart(
  projectRoot: string,
  sessionId: string,
  source: unknown,
  now?: () => Date,
  isAlive: (pid: number) => boolean = hostProcessAlive,
): boolean {
  if (typeof source !== 'string' || !NEW_HOST_SESSION_SOURCES.has(source)) return false;
  const current = currentFeature(projectRoot, sessionId, now);
  const dirNames =
    current !== null
      ? [current]
      : heldInFlightOnBranch(projectRoot, sessionId, now).map((held) => held.dirName);
  let released = false;
  for (const dirName of dirNames) {
    const releases = liveStageAgents(readFeatureStageUnit(projectRoot, dirName))
      .filter(
        (agent) =>
          agent.sessionId === sessionId || agent.hostPid === null || !isAlive(agent.hostPid),
      )
      .map((agent) => agent.rowHash);
    if (releases.length === 0) continue;
    appendFeatureStageRow(
      projectRoot,
      sessionId,
      dirName,
      { kind: RECORD_REPAIR_KIND, reason: STAGE_AGENT_SESSION_RELEASE, releases },
      now,
    );
    released = true;
  }
  return released;
}

export function hasOpenUnendedStage(rows: readonly SessionLedgerRow[]): boolean {
  for (const stage of stagesWithKind(rows, 'stage_start')) {
    if (stageIsOpen(rows, stage)) {
      return true;
    }
  }
  return false;
}

const CLEANLY_ENDED: ReadonlySet<string> = new Set(['complete', 'redone']);
const NOT_REACHED: ReadonlySet<string> = new Set(['missing', 'not-applicable', 'skipped']);

export function isBetweenStages(projectRoot: string, sessionId: string, dirName: string): boolean {
  if (isBundleClosed(projectRoot, dirName)) return false;
  const fold = foldFeature(projectRoot, sessionId, dirName);
  if (fold.lane === null || fold.completeness.missing_stages.length === 0) return false;
  const reached = fold.stages.filter((stage) => !NOT_REACHED.has(stage.state));
  return reached.length > 0 && reached.every((stage) => CLEANLY_ENDED.has(stage.state));
}

export interface DeferCompletionInput {
  projectRoot: string;
  backgroundTasks: unknown;
  sessionId?: string | null;
  adapter: string;
  now?: () => Date;
  probe?: ChecksMarkerProbe;
  record?: boolean;
}

export interface DeferCompletionResult {
  deferred: boolean;
  reason?: string;
  tasks?: number;
  nextStage?: string;
  stoppedSlices?: string[];
  stoppedSlicesNote?: string;
}

export const SLICES_RUNNING_REASON = 'slices running';

function sliceHold(
  projectRoot: string,
  dirName: string | null,
  rows: readonly SessionLedgerRow[],
  nowMs: number,
): { running: number; stopped: string[] } {
  if (dirName === null || developmentEnded(rows)) return { running: 0, stopped: [] };
  const dropped = droppedSlices(projectRoot, dirName, rows);
  return {
    running: runningSlices(rows, nowMs, dropped).length,
    stopped: deadSlices(rows, nowMs, dropped).map((slice) => slice.id),
  };
}

export function stoppedSlicesNote(ids: readonly string[]): string {
  return (
    `paqad: slice ${ids.join(', ')} stopped before slice done. Dispatch it again, or answer a packet ` +
    'to drop it, before stage end development.'
  );
}

function pendingDecisionOf(projectRoot: string, dirName: string): boolean {
  const key = featureChangeKey(dirName);
  return readContractDecisions(projectRoot).some(
    ({ packet, status }) =>
      status !== 'resolved' && (packet as unknown as Record<string, unknown>).change === key,
  );
}

export function deferCompletionForBackgroundStage(
  input: DeferCompletionInput,
): DeferCompletionResult {
  const tasks = runningTasks(Array.isArray(input.backgroundTasks) ? input.backgroundTasks : []);
  const now = input.now ?? (() => new Date());
  const sessionId = resolveSessionId(input.projectRoot, input.sessionId ?? null);
  const checksRunning =
    liveChecksRunningMarker(input.projectRoot, sessionId, { ...input.probe, now }) !== null;
  const dirName = currentFeature(input.projectRoot, sessionId);
  const rows = dirName !== null ? readFeatureStageUnit(input.projectRoot, dirName) : [];
  const payloadNamesAgents = tasks.length > 0 && tasksCarryAgentType(tasks);
  const ledgerAgents = payloadNamesAgents ? 0 : liveStageAgents(rows).length;
  const betweenStages =
    dirName !== null &&
    !hasOpenUnendedStage(rows) &&
    isBetweenStages(input.projectRoot, sessionId, dirName);
  const slices = sliceHold(input.projectRoot, dirName, rows, now().getTime());
  const stopped =
    slices.stopped.length > 0
      ? { stoppedSlices: slices.stopped, stoppedSlicesNote: stoppedSlicesNote(slices.stopped) }
      : {};
  if (
    tasks.length === 0 &&
    !checksRunning &&
    ledgerAgents === 0 &&
    !betweenStages &&
    slices.running === 0
  ) {
    return { deferred: false, ...stopped };
  }

  let reason: string;
  let count: number;
  const stageAgents = stageAgentTaskCount(tasks);
  if (checksRunning) {
    reason = 'checks run still running';
    count = tasks.length;
  } else if (stageAgents > 0) {
    reason = 'stage agent running in background';
    count = stageAgents;
  } else if (ledgerAgents > 0) {
    reason = 'stage agent running in background';
    count = ledgerAgents;
  } else if (slices.running > 0) {
    reason = SLICES_RUNNING_REASON;
    count = slices.running;
  } else if (betweenStages) {
    reason = 'between stages';
    count = tasks.length;
  } else if (!tasksCarryAgentType(tasks) && dirName !== null && hasOpenUnendedStage(rows)) {
    reason = 'background task running while a stage is open';
    count = tasks.length;
  } else {
    return { deferred: false, ...stopped };
  }

  const clockFree =
    reason === 'between stages' ||
    reason === SLICES_RUNNING_REASON ||
    (stageAgents === 0 && ledgerAgents > 0);
  if (!clockFree && deferralCeilingReached(rows, now)) {
    return { deferred: false };
  }

  if (dirName !== null && input.record !== false) {
    appendFeatureStageRow(
      input.projectRoot,
      sessionId,
      dirName,
      { kind: COMPLETION_DEFERRED_KIND, reason, tasks: count },
      input.now,
    );
  }
  const next =
    reason === 'between stages' &&
    dirName !== null &&
    !pendingDecisionOf(input.projectRoot, dirName)
      ? foldFeature(input.projectRoot, sessionId, dirName).completeness.missing_stages[0]
      : undefined;
  return { deferred: true, reason, tasks: count, ...(next ? { nextStage: next } : {}) };
}

function deferralCeilingReached(rows: readonly SessionLedgerRow[], now: () => Date): boolean {
  let firstDeferredAt = Number.POSITIVE_INFINITY;
  for (const row of rows) {
    if (row.kind === 'verify') {
      firstDeferredAt = Number.POSITIVE_INFINITY;
      continue;
    }
    if (row.kind !== COMPLETION_DEFERRED_KIND) continue;
    const at = Date.parse(rowRecordedAt(row)!);
    if (Number.isNaN(at)) continue;
    firstDeferredAt = Math.min(firstDeferredAt, at);
  }
  return now().getTime() - firstDeferredAt >= CHECKS_RUNNING_CEILING_MS;
}

export function onboardingStopNudge(
  projectRoot: string,
  stopSessionId: string | null,
  now: () => Date = () => new Date(),
): string | null {
  const run = readJourneyRun(projectRoot);
  if (run === null || run.status !== 'running' || stopSessionId !== run.owner_session) return null;
  const current = currentJourneyStage(run);
  if (current === null || run.stages[current].status !== 'not_started') return null;
  const nudged = readJourneyEvents(projectRoot, run.run_id).some(
    (event) => event.kind === 'heartbeat' && event.note === `nudge:${current}`,
  );
  if (nudged) return null;
  appendJourneyEvent(projectRoot, {
    ts: now().toISOString(),
    run_id: run.run_id,
    kind: 'heartbeat',
    note: `nudge:${current}`,
  });
  return `paqad: onboarding is between steps and ${statusLine(current)} has not started. Run \`paqad-ai onboarding next\` and carry on, or \`paqad-ai onboarding abandon\` to pause.`;
}
export { sliceEndCommandRefusal } from './slices.js';
