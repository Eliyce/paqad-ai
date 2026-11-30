import { appendFileSync, existsSync, mkdirSync, readdirSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';

import { execaSync } from 'execa';
import { dirname, isAbsolute, join, normalize, relative, resolve } from 'pathe';

import { shouldDebounce, touchMarker } from '@/background/debounce-marker.js';
import type { WorkerCommand } from '@/background/types.js';
import { spawnDetachedWorker } from '@/background/worker-harness.js';
import { PATHS } from '@/core/constants/paths.js';
import { resolveHousekeepingSettings, type HousekeepingSettings } from '@/core/framework-config.js';
import {
  checkPaqadPath,
  removePaqadPath,
  SAFE_SESSION_FILE_ID,
  takeHousekeepingLock,
  type PaqadPathRefusal,
} from '@/core/fs/paqad-remove.js';
import { localLivenessContext, readHeartbeat } from '@/health/heartbeat-files.js';
import { judgeHeartbeat, type LivenessContext } from '@/health/heartbeat-liveness.js';
import { runningStageOfOtherSession } from '@/stage-evidence/stage-agent-holds.js';
import { STAGE_SETTINGS_DIR } from '@/stage-isolation/stage-settings.js';

import { isFeatureFinished, readFeatureRecord } from './feature-record.js';
import { featureChangeKey, isFeatureDirName } from './paths.js';
import { readSessionControl } from './session-control.js';
import { readFeatureStageUnit } from './stage-ledger.js';

export type { HousekeepingSettings, LivenessContext, WorkerCommand };

export const HOUSEKEEPING_BUDGET_MS = 2_000;
export const HOUSEKEEPING_INTERVAL_MS = 24 * 60 * 60 * 1000;
export const KEEP_FULL_LANE_BUNDLES_MIN = 5;

const DAY_MS = 24 * 60 * 60 * 1000;
const GIT_TIMEOUT_MS = 10_000;
const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const ULID_TIME_CHARS = 10;

export type PruneOrigin = 'housekeeping' | 'prune';
export type PruneItemKind = 'session-file' | 'bundle' | 'checkpoint-ref';
export type PruneRefusalReason =
  PaqadPathRefusal | 'missing' | 'tracked' | 'not-ignored' | 'unsafe-session-id' | 'ref-kept';

export interface PruneItem {
  kind: PruneItemKind;
  path: string;
  bytes: number;
}

export interface PruneRefusal {
  path: string;
  reason: PruneRefusalReason;
}

export interface PrunePlan {
  blocked: string | null;
  items: PruneItem[];
  refused: PruneRefusal[];
  bytes: number;
}

export interface CheckpointRef {
  ref: string;
  change: string;
  committed_at?: number;
}

export interface CheckpointRefStore {
  list(projectRoot: string): CheckpointRef[];
  remove(projectRoot: string, ref: string): boolean;
}

export const NO_CHECKPOINT_REFS: CheckpointRefStore = {
  list: () => [],
  remove: () => false,
};

export interface OtherWorktrees {
  roots: string[];
  unreadable: string[];
}

export type WorktreeLister = (projectRoot: string) => OtherWorktrees | null;

export interface PrunePlanOptions {
  now?: () => number;
  env?: NodeJS.ProcessEnv;
  settings?: HousekeepingSettings;
  liveness?: Partial<Omit<LivenessContext, 'now'>>;
  checkpoints?: CheckpointRefStore;
  worktrees?: WorktreeLister;
}

export interface PruneRunOptions extends PrunePlanOptions {
  origin: PruneOrigin;
  dryRun?: boolean;
  budgetMs?: number;
  clock?: () => number;
}

export type PruneStatus = 'done' | 'stopped' | 'blocked' | 'busy' | 'disabled';

export interface PruneCounts {
  session_files: number;
  bundles: number;
  checkpoint_refs: number;
}

export interface PruneResult {
  origin: PruneOrigin;
  dry_run: boolean;
  status: PruneStatus;
  reason: string | null;
  items: PruneItem[];
  counts: PruneCounts;
  bytes: number;
  refused: PruneRefusal[];
  remaining: number;
}

interface GitGuard {
  isTracked(path: string): boolean;
  ignoredOf(paths: readonly string[]): Set<string>;
}

interface SessionFile {
  path: string;
  mtimeMs: number;
  bytes: number;
}

interface ClosedBundle {
  dir: string;
  closedAt: number;
  full: boolean;
}

function runGit(
  projectRoot: string,
  args: string[],
  input?: string,
): { ok: boolean; stdout: string } {
  const result = execaSync('git', args, {
    cwd: projectRoot,
    reject: false,
    timeout: GIT_TIMEOUT_MS,
    windowsHide: true,
    stripFinalNewline: false,
    ...(input === undefined ? { stdin: 'ignore' as const } : { input }),
  });
  return { ok: result.exitCode === 0, stdout: result.stdout };
}

function compareText(a: string, b: string): number {
  return Number(a > b) - Number(a < b);
}

function nulList(text: string): string[] {
  return text.split('\0').filter((part) => part !== '');
}

function readGitGuard(projectRoot: string): GitGuard | null {
  const inside = runGit(projectRoot, ['rev-parse', '--is-inside-work-tree']);
  if (!inside.ok || inside.stdout.trim() !== 'true') {
    return { isTracked: () => false, ignoredOf: (paths) => new Set(paths) };
  }
  const listed = runGit(projectRoot, ['ls-files', '-z', '--', PATHS.AGENCY_DIR]);
  if (!listed.ok) return null;
  const files = new Set(nulList(listed.stdout));
  const dirs = new Set<string>();
  for (const file of files) {
    const parts = file.split('/');
    for (let index = 1; index < parts.length; index += 1) {
      dirs.add(parts.slice(0, index).join('/'));
    }
  }
  return {
    isTracked: (path) => files.has(path) || dirs.has(path),
    ignoredOf: (paths) => {
      if (paths.length === 0) return new Set();
      const checked = runGit(projectRoot, ['check-ignore', '-z', '--stdin'], paths.join('\0'));
      return new Set(nulList(checked.stdout));
    },
  };
}

export interface WorktreeProbe {
  git: (projectRoot: string, args: string[]) => { ok: boolean; stdout: string };
  realPath: (path: string) => string | null;
  platform: NodeJS.Platform;
}

function nativeRealPath(path: string): string | null {
  try {
    return normalize(realpathSync.native(path));
  } catch {
    return null;
  }
}

const NATIVE_WORKTREE_PROBE: WorktreeProbe = {
  git: (projectRoot, args) => runGit(projectRoot, args),
  realPath: nativeRealPath,
  platform: process.platform,
};

interface WorktreeRecord {
  path: string;
  bare: boolean;
  prunable: boolean;
}

function worktreeRecords(fields: readonly string[]): WorktreeRecord[] {
  const records: WorktreeRecord[] = [];
  let current: WorktreeRecord | null = null;
  for (const field of fields) {
    if (field.startsWith('worktree ')) {
      current = { path: field.slice('worktree '.length), bare: false, prunable: false };
      records.push(current);
    } else if (current !== null && field === 'bare') {
      current.bare = true;
    } else if (current !== null && (field === 'prunable' || field.startsWith('prunable '))) {
      current.prunable = true;
    }
  }
  return records;
}

function listWorktreeFields(projectRoot: string, probe: WorktreeProbe): string[] | null {
  const nul = probe.git(projectRoot, ['worktree', 'list', '--porcelain', '-z']);
  if (nul.ok) return nul.stdout.split('\0');
  const plain = probe.git(projectRoot, ['worktree', 'list', '--porcelain']);
  return plain.ok ? plain.stdout.split(/\r?\n/u) : null;
}

function comparablePath(path: string, platform: NodeJS.Platform): string {
  const normalized = normalize(path);
  return platform === 'win32' ? normalized.toLowerCase() : normalized;
}

export function gitOtherWorktrees(
  projectRoot: string,
  probe: WorktreeProbe = NATIVE_WORKTREE_PROBE,
): OtherWorktrees | null {
  const ownRoot = probe.realPath(projectRoot);
  if (ownRoot === null) return null;
  const inside = probe.git(projectRoot, ['rev-parse', '--is-inside-work-tree']);
  if (!inside.ok || inside.stdout.trim() !== 'true') return { roots: [], unreadable: [] };
  const top = probe.git(projectRoot, ['rev-parse', '--show-toplevel']);
  const ownTop = top.ok ? probe.realPath(top.stdout.trim()) : null;
  if (ownTop === null) return null;
  const within = relative(
    comparablePath(ownTop, probe.platform),
    comparablePath(ownRoot, probe.platform),
  );
  if (within.startsWith('..') || isAbsolute(within)) return null;
  const depth = within.split('/').filter((part) => part !== '').length;
  const segments = normalize(ownRoot).split('/');
  const rel = segments.slice(segments.length - depth).join('/');
  const fields = listWorktreeFields(projectRoot, probe);
  if (fields === null) return null;
  const ownKey = comparablePath(ownTop, probe.platform);
  const roots: string[] = [];
  const unreadable: string[] = [];
  for (const record of worktreeRecords(fields)) {
    if (record.bare || record.prunable) continue;
    const treeTop = probe.realPath(record.path);
    if (treeTop === null) {
      unreadable.push(record.path);
      continue;
    }
    if (comparablePath(treeTop, probe.platform) === ownKey) continue;
    roots.push(join(treeTop, rel));
  }
  return { roots: roots.sort(compareText), unreadable: unreadable.sort(compareText) };
}

function readEntries(projectRoot: string, relDir: string) {
  try {
    return readdirSync(join(projectRoot, relDir), { withFileTypes: true }).sort((a, b) =>
      compareText(a.name, b.name),
    );
  } catch {
    return [];
  }
}

const SESSION_FILE_DIRS: ReadonlyArray<{ dir: string; idOf: (name: string) => string }> = [
  { dir: PATHS.HUD_DIR, idOf: (name) => name.split('.')[0]! },
  { dir: PATHS.FEATURE_EVIDENCE_SESSION_DIR, idOf: (name) => name.split('.')[0]! },
  {
    dir: `${PATHS.AGENCY_SESSION_DIR}/${STAGE_SETTINGS_DIR}`,
    idOf: (name) => name.split('.')[0]!,
  },
  { dir: `${PATHS.AGENCY_SESSION_DIR}/plugin-active.d`, idOf: (name) => name },
];

function sessionControlIds(projectRoot: string): string[] {
  return readEntries(projectRoot, PATHS.FEATURE_EVIDENCE_SESSION_DIR)
    .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
    .map((entry) => entry.name.slice(0, -'.json'.length))
    .filter((id) => SAFE_SESSION_FILE_ID.test(id));
}

interface BundleState {
  open: Set<string>;
  closed: ClosedBundle[];
  heldBySession: Map<string, string[]>;
  activeBySession: Map<string, string>;
}

function readBundles(projectRoot: string, refused: PruneRefusal[]): BundleState {
  const heldBySession = new Map<string, string[]>();
  const activeBySession = new Map<string, string>();
  for (const id of sessionControlIds(projectRoot)) {
    const control = readSessionControl(projectRoot, id);
    const names = [control.active, ...control.paused].filter(
      (name): name is string => typeof name === 'string' && name !== '',
    );
    heldBySession.set(id, names);
    if (typeof control.active === 'string' && control.active !== '') {
      activeBySession.set(id, control.active);
    }
  }
  const open = new Set<string>();
  const closed: ClosedBundle[] = [];
  for (const entry of readEntries(projectRoot, PATHS.FEATURE_EVIDENCE_DIR)) {
    if (!isFeatureDirName(entry.name)) continue;
    if (entry.isSymbolicLink()) {
      refused.push({ path: `${PATHS.FEATURE_EVIDENCE_DIR}/${entry.name}`, reason: 'symlink' });
      continue;
    }
    if (!entry.isDirectory()) continue;
    const record = readFeatureRecord(projectRoot, entry.name);
    const closedAt = record === null ? Number.NaN : Date.parse(record.updated_at);
    if (record === null || !isFeatureFinished(record.status) || !Number.isFinite(closedAt)) {
      open.add(entry.name);
      continue;
    }
    closed.push({ dir: entry.name, closedAt, full: record.lane === 'full' });
  }
  return { open, closed, heldBySession, activeBySession };
}

function runningLane(
  projectRoot: string,
  bundles: BundleState,
  context: LivenessContext,
): string | null {
  for (const [sessionId, active] of [...bundles.activeBySession].sort(([a], [b]) =>
    compareText(a, b),
  )) {
    if (!bundles.open.has(active)) continue;
    if (judgeHeartbeat(readHeartbeat(projectRoot, sessionId), context) === 'alive') {
      return `change ${active} is running in session ${sessionId}`;
    }
  }
  for (const dir of [...bundles.open].sort()) {
    const stage = runningStageOfOtherSession(
      readFeatureStageUnit(projectRoot, dir),
      null,
      context.now,
    );
    if (stage !== null) return `the ${stage} stage of change ${dir} is running`;
  }
  return null;
}

function bundlesToRemove(bundles: BundleState, settings: HousekeepingSettings, nowMs: number) {
  const newestFirst = [...bundles.closed].sort(
    (a, b) => b.closedAt - a.closedAt || compareText(b.dir, a.dir),
  );
  const keepAge = settings.ledgerKeepDays * DAY_MS;
  const candidates = new Set(
    newestFirst
      .slice(settings.ledgerKeepChanges)
      .filter((bundle) => nowMs - bundle.closedAt > keepAge),
  );
  const fullFloor = Math.min(
    KEEP_FULL_LANE_BUNDLES_MIN,
    newestFirst.filter((bundle) => bundle.full).length,
  );
  let keptFull = newestFirst.filter((bundle) => bundle.full && !candidates.has(bundle)).length;
  for (const bundle of newestFirst) {
    if (keptFull >= fullFloor) break;
    if (bundle.full && candidates.has(bundle)) {
      candidates.delete(bundle);
      keptFull += 1;
    }
  }
  return newestFirst.filter((bundle) => candidates.has(bundle)).reverse();
}

function sessionFilesToRemove(
  projectRoot: string,
  bundles: BundleState,
  settings: HousekeepingSettings,
  context: LivenessContext,
  refused: PruneRefusal[],
): PruneItem[] {
  const groups = new Map<string, SessionFile[]>();
  for (const { dir, idOf } of SESSION_FILE_DIRS) {
    for (const entry of readEntries(projectRoot, dir)) {
      const path = `${dir}/${entry.name}`;
      const id = idOf(entry.name);
      if (!SAFE_SESSION_FILE_ID.test(id)) {
        refused.push({ path, reason: 'unsafe-session-id' });
        continue;
      }
      const check = checkPaqadPath(projectRoot, path);
      if (!check.ok) {
        refused.push({ path, reason: check.reason });
        continue;
      }
      if (check.kind !== 'file') continue;
      groups.set(id, [
        ...(groups.get(id) ?? []),
        { path, mtimeMs: check.mtimeMs, bytes: check.bytes },
      ]);
    }
  }
  const keepAge = settings.sessionKeepDays * DAY_MS;
  const items: PruneItem[] = [];
  for (const [id, files] of [...groups].sort(([a], [b]) => compareText(a, b))) {
    const holds = bundles.heldBySession.get(id) ?? [];
    if (holds.some((name) => bundles.open.has(name))) continue;
    if (judgeHeartbeat(readHeartbeat(projectRoot, id), context) !== 'gone') continue;
    const newest = Math.max(...files.map((file) => file.mtimeMs));
    if (!(context.now - newest > keepAge)) continue;
    const sorted = [...files].sort((a, b) => compareText(a.path, b.path));
    items.push(
      ...sorted.map((file) => ({
        kind: 'session-file' as const,
        path: file.path,
        bytes: file.bytes,
      })),
    );
  }
  return items;
}

function guarded(paths: readonly string[], git: GitGuard, refused: PruneRefusal[]): Set<string> {
  const untracked = paths.filter((path) => {
    if (!git.isTracked(path)) return true;
    refused.push({ path, reason: 'tracked' });
    return false;
  });
  const ignored = git.ignoredOf(untracked);
  const allowed = new Set<string>();
  for (const path of untracked) {
    if (ignored.has(path)) allowed.add(path);
    else refused.push({ path, reason: 'not-ignored' });
  }
  return allowed;
}

function emptyPlan(blocked: string | null, refused: PruneRefusal[] = []): PrunePlan {
  return { blocked, items: [], refused, bytes: 0 };
}

function ulidTimeMs(change: string): number | null {
  let ms = 0;
  for (const char of change.slice(0, ULID_TIME_CHARS)) {
    const value = CROCKFORD.indexOf(char);
    if (value === -1) return null;
    ms = ms * 32 + value;
  }
  return change.length > ULID_TIME_CHARS ? ms : null;
}

interface WorktreeBundles {
  root: string;
  bundles: BundleState;
}

function readOtherWorktrees(others: OtherWorktrees | null): WorktreeBundles[] {
  return (others?.roots ?? []).map((root) => ({ root, bundles: readBundles(root, []) }));
}

function runningAnywhere(
  projectRoot: string,
  bundles: BundleState,
  others: readonly WorktreeBundles[],
  context: LivenessContext,
): string | null {
  const own = runningLane(projectRoot, bundles, context);
  if (own !== null) return own;
  for (const other of others) {
    const running = runningLane(other.root, other.bundles, context);
    if (running !== null) return `${running} in the work tree ${other.root}`;
  }
  return null;
}

function changeKeys(dirs: Iterable<string>): Set<string> {
  return new Set([...dirs].map((dir) => featureChangeKey(dir)));
}

function checkpointRefsToRemove(
  refs: readonly CheckpointRef[],
  everyTree: readonly BundleState[],
  ownersKnown: boolean,
  settings: HousekeepingSettings,
  nowMs: number,
): CheckpointRef[] {
  const open = new Set<string>();
  const closed = new Set<string>();
  for (const bundles of everyTree) {
    for (const key of changeKeys(bundles.open)) open.add(key);
    for (const key of changeKeys(bundles.closed.map((bundle) => bundle.dir))) closed.add(key);
  }
  const keepAge = settings.ledgerKeepDays * DAY_MS;
  return [...refs]
    .sort((a, b) => compareText(a.ref, b.ref))
    .filter((ref) => {
      if (open.has(ref.change)) return false;
      if (closed.has(ref.change)) return true;
      if (!ownersKnown) return false;
      const born = ulidTimeMs(ref.change);
      if (born === null) return false;
      const newest = Math.max(born, ref.committed_at ?? Number.NEGATIVE_INFINITY);
      return nowMs - newest > keepAge;
    });
}

export function planPrune(projectRoot: string, options: PrunePlanOptions = {}): PrunePlan {
  const nowMs = (options.now ?? Date.now)();
  const settings = options.settings ?? resolveHousekeepingSettings(projectRoot, options.env);
  const context = localLivenessContext(nowMs, options.liveness);
  const refused: PruneRefusal[] = [];
  if (!existsSync(join(projectRoot, PATHS.AGENCY_DIR))) return emptyPlan(null);
  const bundles = readBundles(projectRoot, refused);
  const others = (options.worktrees ?? gitOtherWorktrees)(projectRoot);
  const otherBundles = readOtherWorktrees(others);
  const running = runningAnywhere(projectRoot, bundles, otherBundles, context);
  if (running !== null) return emptyPlan(`a lane is running: ${running}`);
  const git = readGitGuard(projectRoot);
  if (git === null) return emptyPlan('git could not list the tracked files under .paqad/');

  const sessionItems = sessionFilesToRemove(projectRoot, bundles, settings, context, refused);
  const removedBundles = settings.prunesBundles ? bundlesToRemove(bundles, settings, nowMs) : [];
  const bundleItems: PruneItem[] = [];
  for (const bundle of removedBundles) {
    const path = `${PATHS.FEATURE_EVIDENCE_DIR}/${bundle.dir}`;
    const check = checkPaqadPath(projectRoot, path);
    if (check.ok) bundleItems.push({ kind: 'bundle', path, bytes: check.bytes });
    else refused.push({ path, reason: check.reason });
  }
  const candidates = [...sessionItems, ...bundleItems];
  const allowed = guarded(
    candidates.map((item) => item.path),
    git,
    refused,
  );
  const items = candidates.filter((item) => allowed.has(item.path));
  const refs = (options.checkpoints ?? NO_CHECKPOINT_REFS).list(projectRoot);
  const ownersKnown = others !== null && others.unreadable.length === 0;
  const everyTree = [bundles, ...otherBundles.map((other) => other.bundles)];
  for (const ref of checkpointRefsToRemove(refs, everyTree, ownersKnown, settings, nowMs)) {
    items.push({ kind: 'checkpoint-ref', path: ref.ref, bytes: 0 });
  }
  return {
    blocked: null,
    items,
    refused,
    bytes: items.reduce((sum, item) => sum + item.bytes, 0),
  };
}

function countItems(items: readonly PruneItem[]): PruneCounts {
  return {
    session_files: items.filter((item) => item.kind === 'session-file').length,
    bundles: items.filter((item) => item.kind === 'bundle').length,
    checkpoint_refs: items.filter((item) => item.kind === 'checkpoint-ref').length,
  };
}

function resultOf(
  options: PruneRunOptions,
  status: PruneStatus,
  reason: string | null,
  items: PruneItem[],
  refused: PruneRefusal[],
  remaining: number,
): PruneResult {
  return {
    origin: options.origin,
    dry_run: options.dryRun === true,
    status,
    reason,
    items,
    counts: countItems(items),
    bytes: items.reduce((sum, item) => sum + item.bytes, 0),
    refused,
    remaining,
  };
}

export function pruneLogLine(result: PruneResult, at: Date): string {
  const parts = [
    `${at.toISOString()} ${result.origin}${result.dry_run ? ' dry-run' : ''}: ${result.status}`,
    `session_files=${result.counts.session_files}`,
    `bundles=${result.counts.bundles}`,
    `checkpoint_refs=${result.counts.checkpoint_refs}`,
    `bytes=${result.bytes}`,
    `refused=${result.refused.length}`,
    `remaining=${result.remaining}`,
  ];
  if (result.reason !== null) parts.push(`reason=${JSON.stringify(result.reason)}`);
  return parts.join(' ');
}

function writeLogLine(projectRoot: string, result: PruneResult, at: Date): void {
  try {
    const path = join(projectRoot, PATHS.HOUSEKEEPING_LOG);
    mkdirSync(dirname(path), { recursive: true });
    appendFileSync(path, `${pruneLogLine(result, at)}\n`);
  } catch {}
}

function removeItem(projectRoot: string, item: PruneItem, store: CheckpointRefStore) {
  if (item.kind === 'checkpoint-ref') {
    return store.remove(projectRoot, item.path)
      ? { removed: true as const, bytes: 0 }
      : { removed: false as const, reason: 'ref-kept' as const };
  }
  return removePaqadPath(projectRoot, item.path);
}

function executePlan(
  projectRoot: string,
  options: PruneRunOptions,
  plan: PrunePlan,
  lock: { assertHeld(): void },
): PruneResult {
  const clock = options.clock ?? Date.now;
  const started = clock();
  const budget =
    options.budgetMs ??
    (options.origin === 'housekeeping' ? HOUSEKEEPING_BUDGET_MS : Number.POSITIVE_INFINITY);
  const store = options.checkpoints ?? NO_CHECKPOINT_REFS;
  const removed: PruneItem[] = [];
  const refused = [...plan.refused];
  let done = 0;
  for (const item of plan.items) {
    if (clock() - started >= budget) {
      return resultOf(
        options,
        'stopped',
        'time budget used; the rest goes next time',
        removed,
        refused,
        plan.items.length - done,
      );
    }
    try {
      lock.assertHeld();
    } catch (error) {
      return resultOf(
        options,
        'stopped',
        (error as Error).message,
        removed,
        refused,
        plan.items.length - done,
      );
    }
    const outcome = removeItem(projectRoot, item, store);
    done += 1;
    if (outcome.removed) removed.push({ ...item, bytes: outcome.bytes });
    else refused.push({ path: item.path, reason: outcome.reason });
  }
  return resultOf(options, 'done', null, removed, refused, 0);
}

export function runPrune(projectRoot: string, options: PruneRunOptions): PruneResult {
  const at = new Date((options.now ?? Date.now)());
  const result = pruneOnce(projectRoot, options);
  if (existsSync(join(projectRoot, PATHS.AGENCY_DIR))) writeLogLine(projectRoot, result, at);
  return result;
}

function pruneOnce(projectRoot: string, options: PruneRunOptions): PruneResult {
  if (!existsSync(join(projectRoot, PATHS.AGENCY_DIR))) {
    return resultOf(options, 'done', null, [], [], 0);
  }
  const settings = options.settings ?? resolveHousekeepingSettings(projectRoot, options.env);
  const planOptions: PrunePlanOptions = { ...options, settings };
  if (options.origin === 'housekeeping' && !settings.enabled) {
    return resultOf(options, 'disabled', 'housekeeping.enabled is off', [], [], 0);
  }
  if (options.dryRun === true) {
    const plan = planPrune(projectRoot, planOptions);
    return resultOf(
      options,
      plan.blocked === null ? 'done' : 'blocked',
      plan.blocked,
      plan.items,
      plan.refused,
      0,
    );
  }
  const lock = takeHousekeepingLock(projectRoot);
  if (lock === null) {
    return resultOf(options, 'busy', 'another prune or housekeeping run holds the lock', [], [], 0);
  }
  try {
    const plan = planPrune(projectRoot, planOptions);
    if (plan.blocked !== null) {
      return resultOf(options, 'blocked', plan.blocked, [], plan.refused, 0);
    }
    return executePlan(projectRoot, { ...options, settings }, plan, lock);
  } catch (error) {
    return resultOf(
      options,
      'stopped',
      error instanceof Error ? error.message : String(error),
      [],
      [],
      0,
    );
  } finally {
    lock.release();
  }
}

export type HousekeepingSchedule =
  { started: true } | { started: false; reason: 'disabled' | 'debounced' };

export interface ScheduleHousekeepingDeps {
  now?: () => number;
  env?: NodeJS.ProcessEnv;
  spawnWorker?: (worker: WorkerCommand) => void;
}

export function housekeepingWorker(projectRoot: string, cliPath: string): WorkerCommand {
  return {
    modulePath: cliPath,
    args: ['prune', '--housekeeping', '--project-root', resolve(projectRoot)],
    cwd: tmpdir(),
  };
}

export function scheduleHousekeeping(
  projectRoot: string,
  cliPath: string,
  deps: ScheduleHousekeepingDeps = {},
): HousekeepingSchedule {
  const now = deps.now ?? Date.now;
  if (!resolveHousekeepingSettings(projectRoot, deps.env ?? process.env).enabled) {
    return { started: false, reason: 'disabled' };
  }
  const marker = join(projectRoot, PATHS.HOUSEKEEPING_MARKER);
  if (shouldDebounce(marker, HOUSEKEEPING_INTERVAL_MS, now)) {
    return { started: false, reason: 'debounced' };
  }
  touchMarker(marker, now);
  (deps.spawnWorker ?? spawnDetachedWorker)(housekeepingWorker(projectRoot, cliPath));
  return { started: true };
}
