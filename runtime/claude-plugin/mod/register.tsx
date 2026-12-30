import { atom, read, update } from 'claude-code';
import type {
  AgentInfo,
  Elements,
  EngineInterface,
  Register,
  RenderElement,
  RenderNode,
  Timer,
} from 'claude-code';

import {
  CARD_ALL_REASONS,
  CARD_COMPARE,
  cardFits,
  cardFromBlock,
  cardLines,
  decisionCheckArgs,
  evidenceCard,
  evidenceRowLimit,
  evidenceRows,
  isOwnQuestion,
  matchPending,
  matchRated,
  pendingPacketPath,
  questionTexts,
} from './ask-evidence';
import {
  activityLine,
  finishedSince,
  pushActivity,
  runningAgents,
  toolLine,
  type ListedAgent,
} from './agents';
import { allGreenKey, bandHeadline, laneMode, layoutBand, spinnerWord } from './band';
import { chimeBase64 } from './chime';
import { chipFor, chipLine, paqadCall, type Chip } from './chips';
import { COMMAND_NAMES, refusalReason, setCommandName, takenLine } from './command-name';
import {
  ARGUMENT_HINT,
  COMMAND_DESCRIPTION,
  readRepoDecision,
  runPaqadCommand,
  subcommandOf,
  type RepoDecision,
} from './commands';
import {
  ancestorDirs,
  decideStatus,
  homeOf,
  isChimeOn,
  keepsHeartbeat,
  nextSessionRoot,
  registersCommand,
} from './config';
import { drawDesktopBand, type BandActions } from './desktop-band';
import { drawDesktopLedger, type LedgerActions } from './desktop-ledger';
import {
  JOURNEY_CHOICES_PATH,
  buildJourneyLedger,
  journeyPaneView,
  parseChoices,
  type JourneyLedger,
} from './journey-ledger';
import {
  BIND_WATCH_MS,
  JOURNEY_RUN_PATH,
  JOURNEY_VIEW_PATH,
  REVIEW_VIEW_PATHS,
  STALL_MS,
  isOnboardingCommand,
  journeyBand,
  journeyBandShown,
  journeyHeartbeat,
  journeyPrompt,
  newestShown,
  parseJourneyView,
  rebindNeeded,
  type JourneyView,
} from './journey-model';
import {
  drawOnboardTray,
  initialTray,
  toggleTray,
  traySubmitText,
  type TrayActions,
  type TrayState,
} from './onboard-tray';
import {
  ANSWER_TOAST,
  RECORD_WAIT_MS,
  bandIsLive,
  buildDesktopBand,
  checkPending,
  CHECK_CEILING_MS,
  COPIED_MS,
  signoffCheckPrompt,
  settleStart,
  settledChange,
  buildDesktopLedger,
  ledgerAutoTab,
  ledgerIsLive,
  refusesTaskList,
  taskListSentence,
  type DesktopBand,
  type DesktopLedger,
  type SignoffAction,
  type SignoffCheck,
  type TableSitting,
} from './desktop-view';
import {
  ALLOW_ONCE_STALE_CLI,
  ORG_ENFORCED,
  PENDING_DECISIONS_DIR,
  RULE_STOP_ALLOW,
  RULE_STOP_FALSE_POSITIVE,
  RULE_STOP_FIX,
  RULE_STOP_HEADER,
  RULE_STOP_NO_REASON,
  RULE_STOP_REASON_HEADER,
  RULE_STOP_SHOW,
  buildBandView,
  editOutcome,
  entrySentinelPath,
  freshRuleStop,
  heartbeatText,
  isAllowedOnce,
  isDenied,
  isLive,
  isRefreshTool,
  isStageAgent,
  joinPath,
  lastBlockPath,
  outcomeArgs,
  overrideArgs,
  parseSnapshot,
  receiptPath,
  ruleStopQuestion,
  ruleTextQuestion,
  safeSessionId,
  snapshotPath,
  type RuleStop,
} from './model';
import {
  AGENT_TOOLS,
  IDLE_LIVE,
  answeredRuleStopText,
  liveToolCall,
  promptSubmitted,
  questionClosed,
  questionShown,
  toolEnded,
  toolStarted,
  turnEnded,
  turnStarted,
  type LiveState,
} from './live';
import {
  CI_WATCH_TIMED_OUT,
  PAQAD_CLI_TIMEOUT_MS,
  ciWatchHead,
  isGitPush,
  nextCiPoll,
  overrideRecorded,
  refreshReason,
  pauseReason,
  pluginProgramPath,
  withCiPause,
  type PaqadRunResult,
} from './paqad-cli';
import {
  AUTO_OPENED_KEY,
  DEFAULT_PANE_TAB,
  PANE_ID,
  PANE_TITLE,
  buildPaneView,
  ledgerKey,
  readOpenedKeys,
  rememberOpened,
  shouldAutoOpenLedger,
  shownTab,
} from './pane';
import { isReceiptCommand, receiptCard, verdictKey, verdictToast, watchVerdict } from './receipt';
import {
  CLOSE_FOR_NOW,
  CLOSE_HEADER,
  HIDE_ALWAYS,
  MINIMISED_KEY,
  closeQuestion,
  hiddenKey,
  readBandVisibility,
} from './visibility';
import type {
  BandAction,
  BandBlock,
  BandLayout,
  BandRow,
  BandSegment,
  BandSplitRow,
} from './shell';
import { FEATURE_ROUTE } from './status-entry';
import { cardKey, isExpertsCall, tableCardLines, type TableLine } from './table';
import { DECISIONS_DIRS } from './decisions-tab';
import type { PaqadHudSnapshot, PaqadPaneTab, PaqadStatus, PaqadTone } from './types';

async function recordOverride(
  $: EngineInterface,
  args: readonly string[],
  cwd: string,
): Promise<PaqadRunResult> {
  try {
    const program = await paqadProgram($);
    if (program === null) {
      return { ok: false, stdout: '', stderr: 'paqad-ai is not in this plugin' };
    }
    const result = await $.process.run([program, 'rules', 'override', ...args], {
      cwd,
      timeoutMs: PAQAD_CLI_TIMEOUT_MS,
    });
    return {
      ok: result.exitCode === 0 && overrideRecorded(result.stdout),
      stdout: result.stdout,
      stderr: result.stderr,
    };
  } catch (error) {
    return {
      ok: false,
      stdout: '',
      stderr: error instanceof Error ? error.message : String(error),
    };
  }
}

const COMMAND_UNREADABLE = 'paqad could not read its record for this session. Try again.';

const AGENT_TICK_MS = 1500;
const AFTER_TURN_MS = 2000;
const SETTLE_GLOW_MS = 2000;
const HEARTBEAT_MS = 60_000;
const RECORD_RECHECK_MS = 5_000;

const statusAtom = atom({ plugin: 'paqad', key: 'status' } as const, null as PaqadStatus | null);
const snapshotAtom = atom(
  { plugin: 'paqad', key: 'snapshot' } as const,
  null as PaqadHudSnapshot | null,
);
const nowAtom = atom({ plugin: 'paqad', key: 'now' } as const, 0);
const onboardPendingAtom = atom(
  { plugin: 'paqad', key: 'onboardPending' } as const,
  null as TrayState | null,
);
const paneTabAtom = atom({ plugin: 'paqad', key: 'paneTab' } as const, null as PaqadPaneTab | null);
const tableSeatAtom = atom({ plugin: 'paqad', key: 'tableSeat' } as const, null as string | null);
const decisionOpenAtom = atom(
  { plugin: 'paqad', key: 'decisionOpen' } as const,
  null as string | null,
);
const decisionsAllAtom = atom({ plugin: 'paqad', key: 'decisionsAll' } as const, false as boolean);
const minimisedAtom = atom({ plugin: 'paqad', key: 'minimised' } as const, false as boolean);
const hiddenAtom = atom({ plugin: 'paqad', key: 'hidden' } as const, false as boolean);
const closedAtom = atom({ plugin: 'paqad', key: 'bandClosed' } as const, false as boolean);
const unavailableAtom = atom({ plugin: 'paqad', key: 'unavailable' } as const, false as boolean);
const recordMissingAtom = atom(
  { plugin: 'paqad', key: 'recordMissing' } as const,
  null as { root: string; home: string | null } | null,
);
const unboundAtom = atom({ plugin: 'paqad', key: 'unbound' } as const, false as boolean);
const tickAtom = atom({ plugin: 'paqad', key: 'tick' } as const, 0);
const liveAtom = atom({ plugin: 'paqad', key: 'live' } as const, IDLE_LIVE as LiveState);
const signoffCheckAtom = atom(
  { plugin: 'paqad', key: 'signoffCheck' } as const,
  null as SignoffCheck | null,
);
const designTextAtom = atom({ plugin: 'paqad', key: 'designText' } as const, null as string | null);
const copiedAtAtom = atom(
  { plugin: 'paqad', key: 'designCopiedAt' } as const,
  null as number | null,
);
const closingAtom = atom({ plugin: 'paqad', key: 'closing' } as const, false as boolean);
const sidesAtom = atom({ plugin: 'paqad', key: 'tableSides' } as const, false as boolean);
const paneOpenAtom = atom({ plugin: 'paqad', key: 'paneOpen' } as const, false as boolean);
const tableSittingAtom = atom(
  { plugin: 'paqad', key: 'tableSitting' } as const,
  null as TableSitting | null,
);
const greenSeenAtom = atom({ plugin: 'paqad', key: 'greenSeen' } as const, [] as string[]);
const agentsFinishedAtom = atom(
  { plugin: 'paqad', key: 'agentsFinished' } as const,
  {} as Record<string, string[]>,
);
const settleSeenAtom = atom(
  { plugin: 'paqad', key: 'settleSeen' } as const,
  {} as Record<string, number | null>,
);
const tableCardsAtom = atom(
  { plugin: 'paqad', key: 'tableCards' } as const,
  {} as Record<string, string>,
);

const TONE_COLOR: Record<PaqadTone, string | undefined> = {
  neutral: undefined,
  working: 'suggestion',
  'needs-you': 'permission',
  good: 'success',
  warn: 'warning',
  bad: 'error',
};

type TextElement = ReturnType<EngineInterface['ui']['resolve']>['Text'];

function drawLine(Text: TextElement, line: TableLine, wrap: 'wrap' | 'truncate' = 'wrap') {
  return (
    <Text wrap={wrap}>
      {line.map((segment) => (
        <Text
          color={segment.tone ? TONE_COLOR[segment.tone] : undefined}
          dimColor={segment.dim === true}
        >
          {segment.text}
        </Text>
      ))}
    </Text>
  );
}

interface Live {
  root: string;
  sessionId: string;
}

let live: Live | null = null;
let beatOnly: Live | null = null;
let ticker: Timer | null = null;
let agentCalls = 0;
let reading = false;
let readAgain = false;
let lastText: string | null | undefined;
let verdictSeen: string | null | undefined;
let chimeOn = false;
let heartbeat: Timer | null = null;
let tickTimer: Timer | null = null;
let desktopSession = false;
let taskListRefused = false;
let signoffChecking = false;
let boundStart: string | null = null;
let boundSessionId: string | null = null;
let homeDir: string | null = null;
let missingTimer: Timer | null = null;
let commandRegistered = false;
let bindWatch: Timer | null = null;
let bindWatchUntil = 0;
const rawCalls = new Set<string>();

interface CiWatch {
  startedAt: number;
  delay: number | null;
  timer: Timer | null;
  inFlight: boolean;
  head: string;
  forced: boolean;
  endings: number;
}

let agentsWorking: string[] = [];
let ciWatch: CiWatch | null = null;
let ciPause: { reason: string; head: string } | null = null;

const TICK_MS = 400;
const FEATURE_EVIDENCE_DIR = '.paqad/ledger/feature-evidence';

async function liveState($: EngineInterface): Promise<LiveState> {
  return (await read($, liveAtom)) ?? IDLE_LIVE;
}

async function moveLive($: EngineInterface, step: (state: LiveState) => LiveState): Promise<void> {
  try {
    await update($, liveAtom, (state) => step(state ?? IDLE_LIVE));
  } catch {}
}

async function readText($: EngineInterface, path: string): Promise<string | null> {
  try {
    if (!(await $.fs.exists(path))) return null;
    const text = await $.fs.read(path);
    return typeof text === 'string' ? text : null;
  } catch {
    return null;
  }
}

async function readDesignText(
  $: EngineInterface,
  snapshot: PaqadHudSnapshot | null,
): Promise<void> {
  const dir = snapshot?.change?.dir;
  const text =
    live && dir && snapshot?.signoff?.state === 'not_posted'
      ? await readText($, joinPath(live.root, `${FEATURE_EVIDENCE_DIR}/${dir}/hld.md`))
      : null;
  await update($, designTextAtom, () => (text && text.trim() !== '' ? text : null));
}

async function clearCheck($: EngineInterface, at: number): Promise<void> {
  await update($, signoffCheckAtom, (press) => (press?.at === at ? null : (press ?? null)));
}

async function checkSignoff($: EngineInterface): Promise<void> {
  if (signoffChecking) return;
  signoffChecking = true;
  try {
    await checkSignoffOnce($);
  } finally {
    signoffChecking = false;
  }
}

async function checkSignoffOnce($: EngineInterface): Promise<void> {
  const signoff = (await read($, snapshotAtom))?.signoff ?? null;
  if (signoff?.state !== 'awaiting_sign_off') return;
  const now = await $.clock.now();
  if (checkPending(signoff, await read($, signoffCheckAtom), now)) return;
  const press: SignoffCheck = { ref: signoff.ref, at: now };
  await update($, signoffCheckAtom, () => press);
  await update($, nowAtom, () => now);
  if (live && (await liveState($)).turnStartedAt === null) {
    await moveLive($, (state) => promptSubmitted(state, now));
    startTicker($);
  }
  await beat($);
  $.clock.after(CHECK_CEILING_MS, () => void clearCheck($, press.at).then(() => refresh($)));
  try {
    await $.prompt.submit({ text: signoffCheckPrompt(signoff.ref) });
  } catch {
    await clearCheck($, press.at);
  }
  await refresh($);
}

async function copyDesign($: EngineInterface, surface: unknown): Promise<void> {
  const text = await read($, designTextAtom);
  if (!text) return;
  const copied = await $.ui.copy({
    text,
    ...(typeof surface === 'string' ? { surface: surface as never } : {}),
  });
  if (!copied.isCopied) return;
  const now = await $.clock.now();
  await update($, nowAtom, () => now);
  await update($, copiedAtAtom, () => now);
  $.clock.after(COPIED_MS, () => void update($, copiedAtAtom, (at) => (at === now ? null : at)));
}

async function pressSignoff(
  $: EngineInterface,
  action: SignoffAction,
  surface: unknown,
): Promise<void> {
  if (action === 'check') await checkSignoff($);
  else if (action === 'view') await showLedger($, DEFAULT_PANE_TAB);
  else await copyDesign($, surface);
}

async function endCheckWithTurn($: EngineInterface): Promise<void> {
  const press = await read($, signoffCheckAtom);
  const startedAt = (await liveState($)).turnStartedAt;
  if (press && startedAt !== null && startedAt >= press.at) await clearCheck($, press.at);
}

async function existsSafe($: EngineInterface, path: string): Promise<boolean> {
  try {
    return await $.fs.exists(path);
  } catch {
    return true;
  }
}

async function refresh($: EngineInterface): Promise<void> {
  if (!live) return;
  if (reading) {
    readAgain = true;
    return;
  }
  reading = true;
  try {
    do {
      readAgain = false;
      const at = live;
      if (!at) return;
      const path = snapshotPath(at.root, at.sessionId);
      const text = await readText($, path);
      const changed = text !== lastText;
      lastText = text;
      const snapshot = changed
        ? withCiPause(parseSnapshot(text), ciPause?.reason ?? null)
        : await read($, snapshotAtom);
      if (changed) {
        await update($, snapshotAtom, () => snapshot);
        if (snapshot !== null) await update($, recordMissingAtom, () => null);
        const broken = snapshot === null && (text !== null || (await existsSafe($, path)));
        await update($, unavailableAtom, () => broken);
      }
      const watch = watchVerdict(verdictSeen, verdictKey(snapshot?.verdict));
      verdictSeen = watch.seen;
      if (watch.fire && snapshot?.verdict) landVerdict($, snapshot.verdict);
      if (changed) await readDesignText($, snapshot);
      if (changed) await landAllGreen($, snapshot);
      if (changed) await noteSettled($, snapshot);
      if (changed) await autoOpenLedger($, snapshot);
      if (changed) await bringTableForward($, snapshot);
      if (changed || isLive(snapshot) || (await liveState($)).turnStartedAt !== null) {
        const at = await $.clock.now();
        await update($, nowAtom, () => at);
      }
      if (isLive(snapshot)) startTicker($);
      await followCi($, snapshot);
    } while (readAgain);
  } catch {
  } finally {
    reading = false;
  }
  await syncTick($);
}

function stopCiWatch(): void {
  ciWatch?.timer?.cancel();
  ciWatch = null;
}

async function redrawCiNote($: EngineInterface): Promise<void> {
  lastText = undefined;
  await refresh($);
}

async function followCi($: EngineInterface, snapshot: PaqadHudSnapshot | null): Promise<void> {
  if (!live) return;
  const head = ciWatchHead(snapshot);
  if (head === null) {
    if (ciWatch?.forced || ciWatch?.inFlight) return;
    stopCiWatch();
    if (ciPause) {
      ciPause = null;
      await redrawCiNote($);
    }
    return;
  }
  if (ciWatch || ciPause?.head === head) return;
  await startCiWatch($, head, false);
}

async function startCiWatch($: EngineInterface, head: string, forced: boolean): Promise<void> {
  stopCiWatch();
  ciWatch = {
    startedAt: await $.clock.now(),
    delay: null,
    timer: null,
    inFlight: false,
    head,
    forced,
    endings: 0,
  };
  if (ciPause) {
    ciPause = null;
    await redrawCiNote($);
  }
  await scheduleCiPoll($);
}

async function pauseCiWatch($: EngineInterface, reason: string): Promise<void> {
  ciPause = { reason, head: ciWatch?.head ?? '' };
  stopCiWatch();
  await redrawCiNote($);
}

async function scheduleCiPoll($: EngineInterface): Promise<void> {
  const watch = ciWatch;
  if (!watch || watch.timer || watch.inFlight) return;
  const delay = nextCiPoll(watch.startedAt, await $.clock.now());
  if (delay === null) return pauseCiWatch($, CI_WATCH_TIMED_OUT);
  watch.delay = delay;
  watch.timer = $.clock.after(delay, () => void pollCi($, watch));
}

async function paqadProgram($: EngineInterface): Promise<string | null> {
  const program = pluginProgramPath($.plugin.root);
  if (program === null) return null;
  try {
    return (await $.fs.exists(program)) ? program : null;
  } catch {
    return null;
  }
}

async function pollCi($: EngineInterface, watch: CiWatch): Promise<void> {
  const at = live;
  if (ciWatch !== watch || !at || watch.inFlight) return;
  watch.timer = null;
  const program = await paqadProgram($);
  if (program === null) {
    stopCiWatch();
    return;
  }
  watch.inFlight = true;
  let reason: string | null = null;
  try {
    const result = await $.process.run(
      [
        program,
        'delivery-link',
        'refresh',
        '--session',
        at.sessionId,
        '--project-root',
        at.root,
        '--min-age-seconds',
        String(Math.round((watch.delay ?? 0) / 1000)),
      ],
      { cwd: at.root, timeoutMs: PAQAD_CLI_TIMEOUT_MS },
    );
    reason = refreshReason(result.stdout);
  } catch {}
  watch.inFlight = false;
  watch.forced = false;
  if (ciWatch !== watch) return;
  const paused = pauseReason(reason);
  watch.endings = paused === null ? 0 : watch.endings + 1;
  if (paused !== null && watch.endings >= 2) return pauseCiWatch($, paused);
  await refresh($);
  await scheduleCiPoll($);
}

async function watchAfterPush($: EngineInterface): Promise<void> {
  try {
    const ship = (await read($, snapshotAtom))?.ship ?? null;
    if (ship?.pr_state !== 'open') return;
    await startCiWatch($, ship.pr_head ?? '', true);
  } catch {}
}

function landVerdict($: EngineInterface, verdict: NonNullable<PaqadHudSnapshot['verdict']>): void {
  try {
    $.ui.toast(verdictToast(verdict));
  } catch {}
  playChime($);
}

function playChime($: EngineInterface): void {
  if (!chimeOn) return;
  try {
    void $.audio.play({ base64: chimeBase64(), mime: 'audio/wav' }).catch(() => {});
  } catch {}
}

async function landAllGreen($: EngineInterface, snapshot: PaqadHudSnapshot | null): Promise<void> {
  const key = allGreenKey(snapshot);
  if (!key || !snapshot) return;
  const seen = (await read($, greenSeenAtom)) ?? [];
  if (seen.includes(key)) return;
  await update($, greenSeenAtom, (keys) => [...(keys ?? []), key]);
  try {
    $.ui.toast(bandHeadline(snapshot, buildBandView(snapshot, await read($, nowAtom))));
  } catch {}
  playChime($);
}

async function noteSettled($: EngineInterface, snapshot: PaqadHudSnapshot | null): Promise<void> {
  const settled = settledChange(snapshot);
  if (!settled) return;
  const seen = (await read($, settleSeenAtom)) ?? {};
  if (settled.key in seen) return;
  const start = settleStart(settled.endedAt, await $.clock.now());
  await update($, settleSeenAtom, (keys) => ({ ...(keys ?? {}), [settled.key]: start }));
}

async function settledAt(
  $: EngineInterface,
  snapshot: PaqadHudSnapshot | null,
): Promise<number | null> {
  const settled = settledChange(snapshot);
  if (!settled) return null;
  const start = (await read($, settleSeenAtom))?.[settled.key] ?? null;
  if (start === null) return null;
  return (await $.clock.now()) - start < SETTLE_GLOW_MS ? start : null;
}

async function beat($: EngineInterface): Promise<void> {
  const at = live ?? beatOnly;
  if (!at) return;
  try {
    const now = await $.clock.now();
    const previous = await readText(
      $,
      `${at.root}/.paqad/session/hud/${safeSessionId(at.sessionId)}.live`,
    );
    await $.fs.write(
      `${at.root}/.paqad/session/hud/${safeSessionId(at.sessionId)}.live`,
      heartbeatText(previous, at.sessionId, now),
    );
  } catch {}
}

function listedAgents(list: readonly AgentInfo[]): ListedAgent[] {
  return list.map((agent) => ({
    id: agent.id,
    description: agent.description,
    status: agent.status,
  }));
}

async function syncAgents($: EngineInterface, list: readonly AgentInfo[]): Promise<boolean> {
  const listed = listedAgents(list);
  const working = runningAgents(listed);
  const left = finishedSince(agentsWorking, listed);
  agentsWorking = working.map((agent) => agent.id);
  const change = (await read($, snapshotAtom))?.change?.dir ?? null;
  const store = (await read($, agentsFinishedAtom)) ?? {};
  const finished = change ? [...new Set([...(store[change] ?? []), ...left])] : [];
  if (change && left.length > 0) {
    await update($, agentsFinishedAtom, (keys) => ({ ...(keys ?? {}), [change]: finished }));
  }
  await moveLive($, (state) => ({
    ...state,
    agents: {
      running: working,
      lines: working.length > 0 ? (state.agents?.lines ?? []) : [],
      finished: finished.length,
    },
  }));
  return working.length > 0;
}

async function noteActivity($: EngineInterface, line: string | null): Promise<void> {
  if (line === null) return;
  await moveLive($, (state) => ({
    ...state,
    agents: {
      running: state.agents?.running ?? [],
      finished: state.agents?.finished ?? 0,
      lines: pushActivity(state.agents?.lines ?? [], line),
    },
  }));
}

function startTicker($: EngineInterface): void {
  if (ticker || !live) return;
  ticker = $.clock.every(AGENT_TICK_MS, () => {
    void (async () => {
      let running = agentCalls > 0 || (await liveState($)).turnStartedAt !== null;
      try {
        const list = await $.agent.list();
        running ||= list.some(isStageAgent);
        running = (await syncAgents($, list)) || running;
      } catch {}
      if (!running) {
        ticker?.cancel();
        ticker = null;
      }
      await refresh($);
    })();
  });
}

async function readStatus(
  $: EngineInterface,
  start: string,
): Promise<
  PaqadStatus & { root: string | null; onboarded: boolean; chime: boolean; home: string | null }
> {
  const home = homeOf({
    HOME: await $.env.get('HOME'),
    USERPROFILE: await $.env.get('USERPROFILE'),
  });
  let root: string | null = null;
  let journeyRoot: string | null = null;
  for (const dir of ancestorDirs(start, home)) {
    if (await $.fs.exists(joinPath(dir, '.paqad/framework-path.txt'))) {
      root = dir;
      break;
    }
    if (journeyRoot === null && (await $.fs.exists(joinPath(dir, JOURNEY_RUN_PATH)))) {
      journeyRoot = dir;
    }
  }
  const teamConfigs: Array<{ name: string; text: string }> = [];
  let localConfig: string | null = null;
  let paqadYaml: string | null = null;
  if (root) {
    localConfig = await readText($, joinPath(root, '.paqad/.config'));
    paqadYaml = await readText($, joinPath(root, '.paqad/configs/paqad.yaml'));
    const dir = joinPath(root, '.paqad/configs');
    try {
      for (const entry of await $.fs.list(dir)) {
        if (entry.kind !== 'file' || !entry.name.startsWith('.config.')) continue;
        const text = await readText($, joinPath(dir, entry.name));
        if (text !== null) teamConfigs.push({ name: entry.name, text });
      }
    } catch {}
  }
  let engine: { version: string; base?: string } | null = null;
  try {
    engine = await $.session.version();
  } catch {}
  const env = {
    CLAUDE_CODE_REMOTE: await $.env.get('CLAUDE_CODE_REMOTE'),
    PAQAD_DISABLED: await $.env.get('PAQAD_DISABLED'),
    PAQAD_ENABLE: await $.env.get('PAQAD_ENABLE'),
    PAQAD_HUD_VIEW: await $.env.get('PAQAD_HUD_VIEW'),
    PAQAD_HUD_CHIME: await $.env.get('PAQAD_HUD_CHIME'),
  };
  const status = decideStatus({
    onboarded: root !== null,
    journey: journeyRoot !== null,
    env,
    localConfig,
    teamConfigs,
    paqadYaml,
    engine,
  });
  return {
    ...status,
    root: root ?? journeyRoot,
    onboarded: root !== null,
    home,
    chime: isChimeOn({ env, localConfig, teamConfigs, paqadYaml }),
  };
}

async function openPane($: EngineInterface, tab: PaqadPaneTab): Promise<void> {
  try {
    await personPicked($);
    const open = (await read($, paneOpenAtom)) === true;
    const shown = shownTab(await read($, paneTabAtom));
    if (open && shown === tab) {
      await update($, paneOpenAtom, () => false);
      await $.ui.close({ id: PANE_ID });
      return;
    }
    await update($, paneTabAtom, () => tab);
    await update($, paneOpenAtom, () => true);
    await $.ui.open({ id: PANE_ID, title: PANE_TITLE });
  } catch {}
}

async function pickTab($: EngineInterface, tab: PaqadPaneTab): Promise<void> {
  await personPicked($);
  await update($, paneTabAtom, () => tab);
  await update($, paneOpenAtom, () => true);
}

async function personPicked($: EngineInterface): Promise<void> {
  await update($, tableSittingAtom, (sitting) =>
    sitting ? { ...sitting, picked: true } : sitting,
  );
}

async function bringTableForward(
  $: EngineInterface,
  snapshot: PaqadHudSnapshot | null,
): Promise<void> {
  try {
    const shown = shownTab(await read($, paneTabAtom));
    const autoTab = ledgerAutoTab(snapshot, shown, await read($, tableSittingAtom));
    await update($, tableSittingAtom, () => autoTab.sitting);
    const tab = autoTab.tab;
    if (tab) await update($, paneTabAtom, () => tab);
  } catch {}
}

async function autoOpenLedger(
  $: EngineInterface,
  snapshot: PaqadHudSnapshot | null,
): Promise<void> {
  const key = ledgerKey(snapshot);
  if (!key) return;
  const opened = readOpenedKeys(await storeGet($, AUTO_OPENED_KEY));
  if (!shouldAutoOpenLedger(key, opened)) return;
  try {
    await $.store.set(AUTO_OPENED_KEY, rememberOpened(key, opened));
  } catch {
    return;
  }
  if ((await read($, paneOpenAtom)) === true) return;
  try {
    await update($, paneTabAtom, () => DEFAULT_PANE_TAB);
    await update($, paneOpenAtom, () => true);
    await $.ui.open({ id: PANE_ID, title: PANE_TITLE });
  } catch {}
}

async function claimCard($: EngineInterface, toolUseId: string | undefined): Promise<void> {
  if (!toolUseId) return;
  const key = cardKey(await read($, snapshotAtom));
  await update($, tableCardsAtom, (cards) =>
    cards?.[key] ? cards : { ...(cards ?? {}), [key]: toolUseId },
  );
}

function isBlank(node: RenderNode | null | undefined): boolean {
  if (node === null || node === undefined) return true;
  if (typeof node === 'string') return node.trim() === '';
  if (node.type === 'Button') return false;
  const children = (node as { children?: readonly RenderNode[] }).children ?? [];
  return children.every((child) => isBlank(child));
}

async function askReason($: EngineInterface): Promise<string | null> {
  try {
    const answer = await $.ui.ask('Add a reason to the record?', {
      options: [RULE_STOP_NO_REASON, RULE_STOP_FALSE_POSITIVE],
      header: RULE_STOP_REASON_HEADER,
    });
    return answer === RULE_STOP_NO_REASON || answer.trim() === '' ? null : answer.trim();
  } catch {
    return null;
  }
}

async function chooseRuleStop($: EngineInterface, stop: RuleStop): Promise<string> {
  const first = await $.ui.ask(ruleStopQuestion(stop), {
    options: [RULE_STOP_FIX, RULE_STOP_ALLOW, RULE_STOP_SHOW],
    header: RULE_STOP_HEADER,
  });
  if (first !== RULE_STOP_SHOW) return first;
  return $.ui.ask(ruleTextQuestion(stop), {
    options: [RULE_STOP_FIX, RULE_STOP_ALLOW],
    header: RULE_STOP_HEADER,
  });
}

async function readRepoDecisions($: EngineInterface, root: string): Promise<RepoDecision[]> {
  const dir = joinPath(root, PENDING_DECISIONS_DIR);
  if (!(await $.fs.exists(dir))) return [];
  try {
    const names = (await $.fs.list(dir))
      .filter((entry) => entry.kind === 'file' && entry.name.endsWith('.json'))
      .map((entry) => entry.name)
      .sort();
    const packets: RepoDecision[] = [];
    for (const name of names) {
      packets.push(readRepoDecision(name, await readText($, joinPath(dir, name))));
    }
    return packets;
  } catch {
    return [];
  }
}

async function hasPendingDecision($: EngineInterface, root: string): Promise<boolean> {
  const dir = joinPath(root, PENDING_DECISIONS_DIR);
  if (!(await $.fs.exists(dir))) return false;
  try {
    return (await $.fs.list(dir)).some((entry) => entry.kind === 'file');
  } catch {
    return true;
  }
}

async function logOverrideFailure(
  $: EngineInterface,
  stderr: string,
  token: string,
): Promise<void> {
  const text = token === '' ? stderr : stderr.split(token).join('<token>');
  try {
    await $.ui.log(`paqad-ai rules override failed: ${text.trim() || 'no output'}`, {
      to: 'debug',
    });
  } catch {}
}

async function markRuleStopAnswered(
  $: EngineInterface,
  root: string,
  sessionId: string,
): Promise<void> {
  const text = answeredRuleStopText(await readText($, lastBlockPath(root, sessionId)));
  if (text === null) return;
  try {
    await $.fs.write(
      `${root}/.paqad/session/hud/${safeSessionId(sessionId)}.last-block.json`,
      text,
    );
  } catch {}
}

async function allowRuleStopOnce(
  $: EngineInterface,
  toolUseId: string | undefined,
): Promise<RuleStop | null> {
  try {
    const at = live;
    if (!at) return null;
    const stop = freshRuleStop(
      await readText($, lastBlockPath(at.root, at.sessionId)),
      at.sessionId,
      toolUseId,
    );
    if (!stop) return null;
    if (stop.managed) {
      $.ui.toast(ORG_ENFORCED);
      return null;
    }
    if (!stop.sole || (await hasPendingDecision($, at.root))) return null;
    if (!(await $.fs.exists(entrySentinelPath(at.root, at.sessionId)))) return null;
    await moveLive($, questionShown);
    let choice: string | null = null;
    try {
      choice = await chooseRuleStop($, stop);
    } finally {
      await moveLive($, questionClosed);
      if (choice !== RULE_STOP_ALLOW) await markRuleStopAnswered($, at.root, at.sessionId);
    }
    if (choice !== RULE_STOP_ALLOW) return null;
    await moveLive($, questionShown);
    const reason = await askReason($);
    await moveLive($, questionClosed);
    const ran = await recordOverride($, overrideArgs(stop, at.sessionId, at.root, reason), at.root);
    if (!ran.ok) {
      $.ui.toast('paqad could not record the override, so the edit stays blocked.');
      await logOverrideFailure($, ran.stderr, stop.token);
      return null;
    }
    await refresh($);
    return stop;
  } catch {
    return null;
  }
}

async function stopAllowedOnce($: EngineInterface, stop: RuleStop): Promise<boolean> {
  try {
    const at = live;
    if (at && isAllowedOnce(await readText($, lastBlockPath(at.root, at.sessionId)), stop)) {
      return true;
    }
    $.ui.toast(ALLOW_ONCE_STALE_CLI);
  } catch (error) {
    await logOverrideFailure($, error instanceof Error ? error.message : String(error), stop.token);
  }
  return false;
}

async function retryAllowedOnce(
  $: EngineInterface,
  stop: RuleStop,
  retry: () => Promise<unknown>,
): Promise<unknown> {
  const result = await retry();
  const at = live;
  if (at) {
    const ran = await recordOverride(
      $,
      outcomeArgs(stop, at.sessionId, at.root, editOutcome(result)),
      at.root,
    );
    if (ran.stderr.trim() !== '') await logOverrideFailure($, ran.stderr, stop.token);
  }
  return result;
}

type UiElements = ReturnType<EngineInterface['ui']['resolve']>;

async function storeSet($: EngineInterface, key: string, value: boolean): Promise<void> {
  try {
    if (value) await $.store.set(key, true);
    else await $.store.delete(key);
  } catch {}
}

async function storeGet($: EngineInterface, key: string): Promise<unknown> {
  try {
    return await $.store.get(key);
  } catch {
    return undefined;
  }
}

async function setMinimised($: EngineInterface, value: boolean): Promise<void> {
  await update($, minimisedAtom, () => value);
  await storeSet($, MINIMISED_KEY, value);
}

async function setHidden($: EngineInterface, value: boolean): Promise<void> {
  await update($, hiddenAtom, () => value);
  if (live) await storeSet($, hiddenKey(live.root), value);
}

async function askClose($: EngineInterface): Promise<void> {
  let answer: string;
  try {
    answer = await $.ui.ask(closeQuestion(), {
      options: [CLOSE_FOR_NOW, HIDE_ALWAYS],
      header: CLOSE_HEADER,
    });
  } catch {
    return;
  }
  if (answer === CLOSE_FOR_NOW) await update($, closedAtom, () => true);
  else if (answer === HIDE_ALWAYS) await setHidden($, true);
}

async function showBand($: EngineInterface, all: boolean): Promise<void> {
  await update($, closedAtom, () => false);
  await setHidden($, false);
  if (all) await setMinimised($, false);
}

async function pressAction($: EngineInterface, action: BandAction): Promise<void> {
  if (action === 'minimise') await setMinimised($, true);
  else if (action === 'restore') await setMinimised($, false);
  else if (action === 'close') await askClose($);
  else await showBand($, action === 'show');
}

async function desktopBandOf(
  $: EngineInterface,
  size: { columns: number; maxRows: number },
): Promise<DesktopBand> {
  const journey = await journeyBandOf($, size);
  if (journey !== null) return journey;
  const snapshot = await read($, snapshotAtom);
  return buildDesktopBand({
    snapshot,
    settledAtMs: await settledAt($, snapshot),
    unbound: (await read($, unboundAtom)) === true,
    unavailable: (await read($, unavailableAtom)) === true,
    now: (await read($, nowAtom)) ?? 0,
    turnStartedAt: (await liveState($)).turnStartedAt,
    live: await liveState($),
    visibility: readBandVisibility(
      { minimised: await read($, minimisedAtom), hidden: await read($, hiddenAtom) },
      await read($, closedAtom),
    ),
    menuOpen: (await read($, closingAtom)) === true,
    signoffCheck: await read($, signoffCheckAtom),
    missingRecord: await read($, recordMissingAtom),
    design: (await read($, designTextAtom)) !== null,
    copiedAt: await read($, copiedAtAtom),
    ...size,
  });
}

async function drawsLive($: EngineInterface): Promise<boolean> {
  const status = await read($, statusAtom);
  if (!desktopSession || !status?.on) return false;
  if (bandIsLive(await desktopBandOf($, { columns: 93, maxRows: 12 }))) return true;
  if ((await read($, paneOpenAtom)) !== true) return false;
  return ledgerIsLive(
    buildDesktopLedger({
      snapshot: await read($, snapshotAtom),
      unbound: (await read($, unboundAtom)) === true,
      unavailable: (await read($, unavailableAtom)) === true,
      tab: await read($, paneTabAtom),
      now: (await read($, nowAtom)) ?? 0,
      specText: null,
      live: await liveState($),
    }),
  );
}

function stopTick(): void {
  tickTimer?.cancel();
  tickTimer = null;
}

async function advanceTick($: EngineInterface): Promise<void> {
  try {
    const now = await $.clock.now();
    await update($, nowAtom, () => now);
    await update($, tickAtom, (tick) => (tick ?? 0) + 1);
  } catch {
    stopTick();
  }
}

async function syncTick($: EngineInterface): Promise<void> {
  try {
    if (!(await drawsLive($))) {
      stopTick();
      return;
    }
    if (!tickTimer) tickTimer = $.clock.every(TICK_MS, () => void advanceTick($));
  } catch {
    stopTick();
  }
}

async function toggleLedger($: EngineInterface): Promise<void> {
  if ((await read($, paneOpenAtom)) === true) {
    await update($, paneOpenAtom, () => false);
    await $.ui.close({ id: PANE_ID });
    return;
  }
  await showLedger($, DEFAULT_PANE_TAB);
}

async function showLedger($: EngineInterface, tab: PaqadPaneTab): Promise<void> {
  await update($, paneTabAtom, () => tab);
  await update($, paneOpenAtom, () => true);
  await $.ui.open({ id: PANE_ID, title: PANE_TITLE });
}

async function specTextOf(
  $: EngineInterface,
  snapshot: PaqadHudSnapshot | null,
): Promise<string | null> {
  const dir = snapshot?.change?.dir;
  if (!live || !dir || !snapshot?.table?.credits.length) return null;
  return readText($, joinPath(live.root, `${FEATURE_EVIDENCE_DIR}/${dir}/spec.md`));
}

async function openedDecisionOf(
  $: EngineInterface,
  snapshot: PaqadHudSnapshot | null,
  id: string | null,
): Promise<{ id: string; text: string | null } | null> {
  if (!live || !snapshot || id === null) return null;
  const done = snapshot.decisions.resolved_rows.find((row) => row.id === id);
  const waiting = snapshot.decisions.pending.find((row) => row.id === id);
  const file = done?.file ?? waiting?.file;
  if (!file) return null;
  const dir = done ? DECISIONS_DIRS.resolved : DECISIONS_DIRS.pending;
  return { id, text: await readText($, joinPath(live.root, `${dir}/${file}`)) };
}

async function ratedCard($: EngineInterface, root: string, id: string): Promise<string[] | null> {
  const program = await paqadProgram($);
  if (program === null) return null;
  try {
    const result = await $.process.run(decisionCheckArgs(program, id, root), {
      cwd: root,
      timeoutMs: PAQAD_CLI_TIMEOUT_MS,
    });
    return cardFromBlock(result.stdout);
  } catch {
    return null;
  }
}

async function compareReasons($: EngineInterface, id: string): Promise<void> {
  try {
    await update($, decisionOpenAtom, () => id);
    await showLedger($, 'decisions');
    await syncTick($);
  } catch {}
}

async function answerInChat($: EngineInterface, text: string): Promise<void> {
  let filled = false;
  try {
    filled = (await $.prompt.fill({ text, mode: 'replace' })).isFilled;
  } catch {}
  if (filled) return;
  try {
    $.ui.toast(ANSWER_TOAST);
  } catch {}
}

function ledgerActions($: EngineInterface): LedgerActions {
  const act = (work: () => Promise<unknown>) =>
    void work()
      .then(() => syncTick($))
      .catch(() => syncTick($));
  return {
    tab: (tab) => act(() => pickTab($, tab)),
    answer: (text) => act(() => answerInChat($, text)),
    sides: () => act(() => update($, sidesAtom, (open) => open !== true)),
    seat: (role) => act(() => update($, tableSeatAtom, (seat) => (seat === role ? null : role))),
    decision: (id) => act(() => update($, decisionOpenAtom, (open) => (open === id ? null : id))),
    showAll: () => act(() => update($, decisionsAllAtom, () => true)),
  };
}

function desktopActions($: EngineInterface): BandActions {
  const act = (work: () => Promise<void>) => () =>
    void work()
      .then(() => syncTick($))
      .catch(() => syncTick($));
  const closing = (open: boolean) => update($, closingAtom, () => open);
  return {
    ledger: act(() => toggleLedger($)),
    flags: act(() => showLedger($, DEFAULT_PANE_TAB)),
    minimise: act(async () => {
      await closing(false);
      await setMinimised($, true);
    }),
    expand: act(() => setMinimised($, false)),
    close: act(() => update($, closingAtom, (open) => open !== true)),
    closeNow: act(async () => {
      await closing(false);
      await update($, closedAtom, () => true);
    }),
    hideAlways: act(async () => {
      await closing(false);
      await setHidden($, true);
    }),
    cancel: act(() => closing(false)),
    show: act(() => showBand($, true)),
    signoff: (action, surface) => act(() => pressSignoff($, action, surface))(),
    journey: (button, prompt) =>
      act(() => $.prompt.submit({ text: prompt ?? journeyPrompt(button) }))(),
  };
}

async function journeyViewOf($: EngineInterface): Promise<JourneyView | null> {
  const root = live?.root ?? null;
  if (root === null) return null;
  return parseJourneyView(await readText($, joinPath(root, JOURNEY_VIEW_PATH)));
}

async function bandViewOf($: EngineInterface): Promise<JourneyView | null> {
  const now = (await read($, nowAtom)) ?? 0;
  const onboarding = await journeyViewOf($);
  if (journeyBandShown(onboarding, now)) return onboarding;
  const root = live?.root ?? null;
  const route = (await read($, snapshotAtom))?.route ?? null;
  if (root === null || route === null || !(route in REVIEW_VIEW_PATHS)) return onboarding;
  const reviews = await Promise.all(
    Object.values(REVIEW_VIEW_PATHS).map(async (path) =>
      parseJourneyView(await readText($, joinPath(root, path))),
    ),
  );
  return newestShown(reviews, now) ?? onboarding;
}

async function journeyLedgerOf(
  $: EngineInterface,
  tab: PaqadPaneTab | null,
  snapshot: PaqadHudSnapshot | null,
): Promise<JourneyLedger | null> {
  const root = live?.root ?? null;
  const view = await journeyViewOf($);
  const now = (await read($, nowAtom)) ?? 0;
  if (root === null || view === null || !journeyBandShown(view, now)) return null;
  const choices = parseChoices(await readText($, joinPath(root, JOURNEY_CHOICES_PATH)));
  const workflow = snapshot?.workflow?.name === 'onboarding' ? snapshot.workflow : null;
  return buildJourneyLedger({ view, choices, tab, workflow, now });
}

async function journeyBandOf(
  $: EngineInterface,
  size: { columns: number },
): Promise<DesktopBand | null> {
  const view = await bandViewOf($);
  const now = (await read($, nowAtom)) ?? 0;
  if (!journeyBandShown(view, now) || view === null) return null;
  const beat = journeyHeartbeat(view);
  const heartbeat = Number.isFinite(beat) ? beat : now;
  const stalled = view.status === 'running' && now - heartbeat > STALL_MS;
  return {
    kind: 'onboarding',
    model: journeyBand(view, { columns: size.columns, stalled }),
    columns: size.columns,
  };
}

function drawSegment($: EngineInterface, ui: UiElements, segment: BandSegment, index: number) {
  const { Text, Button } = ui;
  const tab = segment.opens;
  const action = segment.action;
  if (tab || action) {
    return (
      <Button
        key={segment.key ?? `paqad-${tab ?? action}-${index}`}
        plain
        {...(segment.hotkey ? { hotkey: segment.hotkey } : {})}
        dimColor={segment.dim === true}
        onPress={() => void (tab ? openPane($, tab) : pressAction($, action!))}
      >
        <Text color={segment.tone ? TONE_COLOR[segment.tone] : undefined}>{segment.text}</Text>
      </Button>
    );
  }
  return (
    <Text
      color={segment.tone ? TONE_COLOR[segment.tone] : undefined}
      dimColor={segment.dim === true}
    >
      {segment.text}
    </Text>
  );
}

function drawRow($: EngineInterface, ui: UiElements, row: BandRow) {
  const { Box, Text } = ui;
  if (!row.some((segment) => segment.opens || segment.action)) {
    return (
      <Text wrap="truncate">{row.map((segment, index) => drawSegment($, ui, segment, index))}</Text>
    );
  }
  return (
    <Box flexDirection="row">{row.map((segment, index) => drawSegment($, ui, segment, index))}</Box>
  );
}

function drawSplit($: EngineInterface, ui: UiElements, split: BandSplitRow) {
  const { Box } = ui;
  return (
    <Box flexDirection="row">
      <Box flexDirection="row" flexGrow={1}>
        {drawRow($, ui, split.left)}
      </Box>
      <Box flexDirection="row">{drawRow($, ui, split.right)}</Box>
    </Box>
  );
}

function drawBlock($: EngineInterface, ui: UiElements, block: BandBlock, desktop: boolean) {
  const { Box, Text } = ui;
  const Svg = desktop && 'Svg' in ui ? ui.Svg : null;
  return (
    <Box key={block.key} flexDirection="column" flexGrow={1}>
      {drawRow($, ui, block.title)}
      {block.svg && Svg ? (
        <Svg
          source={block.svg.source}
          alt={block.svg.alt}
          width={block.svg.width}
          height={block.svg.height}
        />
      ) : block.cells.length > 0 ? (
        <Box flexDirection="row">
          {block.cells.map((cell) => (
            <Box key={cell.key} flexDirection="column" paddingRight={1}>
              <Text
                color={cell.top.tone ? TONE_COLOR[cell.top.tone] : undefined}
                dimColor={cell.top.dim === true}
              >
                {cell.top.text}
              </Text>
              <Text
                color={cell.bottom.tone ? TONE_COLOR[cell.bottom.tone] : undefined}
                dimColor={cell.bottom.dim === true}
              >
                {cell.bottom.text}
              </Text>
            </Box>
          ))}
        </Box>
      ) : null}
      {block.note ? drawRow($, ui, block.note) : null}
    </Box>
  );
}

function drawBand($: EngineInterface, event: { surface: string }, layout: BandLayout) {
  const ui = $.ui.resolve(event as never) as UiElements;
  const { Box } = ui;
  if (layout.kind === 'none') return null;
  if (layout.kind === 'line') return drawRow($, ui, layout.row);
  const desktop = event.surface === 'desktop';
  return (
    <Box
      flexDirection="column"
      borderStyle="round"
      borderColor={TONE_COLOR[layout.tone]}
      paddingX={1}
    >
      {drawSplit($, ui, layout.header)}
      {layout.activity.map((row) => drawRow($, ui, row))}
      {layout.blocks.length > 0 ? (
        <Box flexDirection={layout.direction}>
          {layout.blocks.map((block) => drawBlock($, ui, block, desktop))}
        </Box>
      ) : null}
      {layout.footer ? drawSplit($, ui, layout.footer) : null}
    </Box>
  );
}

async function bind($: EngineInterface, root: string, chime: boolean): Promise<void> {
  chimeOn = chime;
  let sessionId: string | null = null;
  try {
    sessionId = await $.session.id();
  } catch {}
  if (!sessionId) {
    try {
      await update($, unboundAtom, () => true);
    } catch {}
    return;
  }
  live = { root: root.replace(/[\\/]+$/, '') || root, sessionId };
  try {
    const minimised = (await storeGet($, MINIMISED_KEY)) === true;
    const hidden = (await storeGet($, hiddenKey(root))) === true;
    await update($, minimisedAtom, () => minimised);
    await update($, hiddenAtom, () => hidden);
    await update($, closedAtom, () => false);
  } catch {}
  await beat($);
  try {
    heartbeat = $.clock.every(HEARTBEAT_MS, () => void beat($));
  } catch {}
  await refresh($);
  try {
    missingTimer = $.clock.after(RECORD_WAIT_MS, () => void checkRecord($));
  } catch {}
}

async function bindHeartbeatOnly($: EngineInterface, root: string): Promise<void> {
  let sessionId: string | null = null;
  try {
    sessionId = await $.session.id();
  } catch {}
  if (!sessionId) return;
  beatOnly = { root: root.replace(/[\\/]+$/, '') || root, sessionId };
  await beat($);
  try {
    heartbeat = $.clock.every(HEARTBEAT_MS, () => void beat($));
  } catch {}
}

async function checkRecord($: EngineInterface): Promise<void> {
  missingTimer = null;
  const at = live;
  if (!at) return;
  await refresh($);
  try {
    if (live !== at) return;
    const missing =
      (await read($, snapshotAtom)) === null && (await read($, unavailableAtom)) !== true;
    await update($, recordMissingAtom, () => (missing ? { root: at.root, home: homeDir } : null));
    if (missing) missingTimer = $.clock.after(RECORD_RECHECK_MS, () => void checkRecord($));
  } catch {}
}

async function registerCommand($: EngineInterface): Promise<void> {
  const refusals: string[] = [];
  try {
    await $.command.register({
      name: 'paqad',
      description: COMMAND_DESCRIPTION,
      argumentHint: ARGUMENT_HINT,
      immediate: true,
    });
    setCommandName('paqad');
    return;
  } catch (error) {
    refusals.push(refusalReason(error));
  }
  try {
    await $.command.register({
      name: 'paqad-hud',
      description: COMMAND_DESCRIPTION,
      argumentHint: ARGUMENT_HINT,
      immediate: true,
    });
    setCommandName('paqad-hud');
  } catch (error) {
    refusals.push(refusalReason(error));
  }
  try {
    await $.ui.log(takenLine(refusals), { to: 'debug' });
  } catch {}
}

async function answerCommand($: EngineInterface, args: string): Promise<{ text: string }> {
  const status = await read($, statusAtom);
  if (live) await refresh($);
  const at = live;
  const sub = subcommandOf(args);
  if (status?.on && at && sub === 'show') await showBand($, true);
  if (status?.on && at && sub === 'hide') await setHidden($, true);
  const answer = runPaqadCommand({
    ...(status?.on && at && sub === 'decisions'
      ? { repoDecisions: await readRepoDecisions($, at.root) }
      : {}),
    args,
    standDown: status?.on ? null : (status?.reason ?? 'not-onboarded'),
    snapshot: await read($, snapshotAtom),
    receipt: at ? await readText($, receiptPath(at.root, at.sessionId)) : null,
    now: await $.clock.now(),
  });
  if (answer.onboard) await update($, onboardPendingAtom, () => initialTray(false));
  return { text: answer.text };
}

function trayActions($: EngineInterface, state: TrayState): TrayActions {
  return {
    toggle: (key) => void update($, onboardPendingAtom, () => toggleTray(state, key)),
    dismiss: () => void update($, onboardPendingAtom, () => null),
    start: () =>
      void (async () => {
        const text = traySubmitText(state, (await $.session.id()) ?? 'unknown');
        if (text === null) return;
        await update($, onboardPendingAtom, () => null);
        await $.prompt.submit({ text });
        await watchForJourney($);
      })(),
  };
}

async function clearBinding($: EngineInterface): Promise<void> {
  live = null;
  beatOnly = null;
  stopBindWatch();
  await moveLive($, turnEnded);
  lastText = undefined;
  verdictSeen = undefined;
  chimeOn = false;
  rawCalls.clear();
  ticker?.cancel();
  ticker = null;
  agentsWorking = [];
  stopCiWatch();
  ciPause = null;
  heartbeat?.cancel();
  heartbeat = null;
  missingTimer?.cancel();
  missingTimer = null;
  stopTick();
  try {
    await update($, recordMissingAtom, () => null);
  } catch {}
}

async function resolveRoot(
  $: EngineInterface,
  start: string,
): Promise<Awaited<ReturnType<typeof readStatus>> | null> {
  boundStart = start;
  let status: Awaited<ReturnType<typeof readStatus>> | null = null;
  try {
    const found = await readStatus($, start);
    status = found;
    homeDir = found.home;
    await update($, unboundAtom, () => false);
    await update($, statusAtom, () => ({ on: found.on, reason: found.reason }));
  } catch (error) {
    await logDebug($, `paqad HUD could not read its status at ${start}: ${String(error)}`);
  }
  if (status && !status.on) {
    await logDebug($, `paqad HUD stands down at ${start}: ${status.reason ?? 'not-onboarded'}`);
  }
  if (status?.on && status.root) await bind($, status.root, status.chime);
  else if (status && status.onboarded && status.root && keepsHeartbeat(status)) {
    await bindHeartbeatOnly($, status.root);
  }
  return status;
}

async function recheckRoot($: EngineInterface): Promise<void> {
  const start = boundStart;
  if (start === null) return;
  let found: Awaited<ReturnType<typeof readStatus>>;
  try {
    found = await readStatus($, start);
  } catch {
    return;
  }
  const before = { on: (await read($, statusAtom))?.on === true, root: live?.root ?? null };
  if (!rebindNeeded(before, { on: found.on, root: found.root })) return;
  await clearBinding($);
  const status = await resolveRoot($, start);
  if (status && registersCommand(status)) await registerCommandOnce($);
}

function stopBindWatch(): void {
  bindWatch?.cancel();
  bindWatch = null;
}

async function watchForJourney($: EngineInterface): Promise<void> {
  if (live || bindWatch) return;
  try {
    bindWatchUntil = (await $.clock.now()) + BIND_WATCH_MS;
    bindWatch = $.clock.every(AGENT_TICK_MS, () => {
      void (async () => {
        await recheckRoot($);
        if (live || (await $.clock.now()) > bindWatchUntil) stopBindWatch();
      })();
    });
  } catch {}
}

async function logDebug($: EngineInterface, text: string): Promise<void> {
  try {
    await $.ui.log(text, { to: 'debug' });
  } catch {}
}

async function registerCommandOnce($: EngineInterface): Promise<void> {
  if (commandRegistered) return;
  commandRegistered = true;
  await registerCommand($);
}

async function sessionIdOf($: EngineInterface): Promise<string | null> {
  try {
    return (await $.session.id()) ?? null;
  } catch {
    return null;
  }
}

async function currentBinding($: EngineInterface): Promise<{
  root: string;
  sessionId: string | null;
}> {
  const root = await $.session.root();
  return { root, sessionId: await sessionIdOf($) };
}

function learnSurface(event: unknown): void {
  if ((event as { surface?: unknown }).surface === 'desktop') desktopSession = true;
}

async function followRoot($: EngineInterface): Promise<void> {
  const bound = boundStart === null ? null : { root: boundStart, sessionId: boundSessionId };
  let current: { root: string; sessionId: string | null } | null = null;
  const start = await nextSessionRoot(bound, async () => {
    current = await currentBinding($);
    return current;
  });
  if (start === null) return;
  boundSessionId = (current as { sessionId: string | null } | null)?.sessionId ?? null;
  await clearBinding($);
  try {
    await update($, statusAtom, () => null);
  } catch {}
  const status = await resolveRoot($, start);
  if (status && registersCommand(status)) await registerCommandOnce($);
}

export const register: Register = (on) => {
  on('session.start', async ($, e, next) => {
    learnSurface(e);
    let current: { root: string; sessionId: string | null } | null = null;
    try {
      current = await currentBinding($);
    } catch {}
    if (
      current !== null &&
      boundStart !== null &&
      current.root === boundStart &&
      current.sessionId === boundSessionId
    ) {
      await recheckRoot($);
      return next(e);
    }
    await clearBinding($);
    taskListRefused = false;
    signoffChecking = false;
    desktopSession = (e as { surface?: unknown }).surface === 'desktop';
    setCommandName(COMMAND_NAMES[0]);
    boundStart = null;
    boundSessionId = current?.sessionId ?? null;
    commandRegistered = false;
    let status: Awaited<ReturnType<typeof readStatus>> | null = null;
    try {
      if (current !== null) status = await resolveRoot($, current.root);
    } catch {}
    if (status && registersCommand(status)) await registerCommandOnce($);
    return next(e);
  });

  on('command.run', { command: 'paqad' }, async ($, e) => answerCommand($, e.args)).catch(() => ({
    text: COMMAND_UNREADABLE,
  }));
  on('command.run', { command: 'paqad-hud' }, async ($, e) => answerCommand($, e.args)).catch(
    () => ({
      text: COMMAND_UNREADABLE,
    }),
  );

  on('prompt.submit', async ($, e, next) => {
    learnSurface(e);
    await followRoot($);
    if (!live) await recheckRoot($);
    taskListRefused = false;
    if (live) {
      const now = await $.clock.now();
      await moveLive($, (state) => promptSubmitted(state, now));
      startTicker($);
      await syncTick($);
    }
    await beat($);
    const result = await next(e);
    await refresh($);
    return result;
  }).catch(($, e, next) => next(e));

  on('tool.call', { tool: 'mcp__ccd_turn__update_plan' }, async ($, e, next) => {
    if (!live || taskListRefused) return next(e);
    const snapshot = await read($, snapshotAtom);
    if (snapshot?.route !== FEATURE_ROUTE) return next(e);
    if (!refusesTaskList(snapshot.lane, e as unknown as Record<string, unknown>)) return next(e);
    taskListRefused = true;
    return { deny: taskListSentence(snapshot.lane) };
  }).catch(($, e, next) => next(e));

  on('tool.call', async ($, e, next) => {
    const tool = String(e.tool);
    const input = e as unknown as { command?: unknown };
    if (!live) {
      const result = await next(e);
      if (isOnboardingCommand(tool, input)) await recheckRoot($);
      return result;
    }
    const isAgent = AGENT_TOOLS.has(tool);
    const agentId = (e as { agentId?: unknown }).agentId;
    if (isExpertsCall(tool, input)) {
      await claimCard($, (e as { tool_use_id?: string }).tool_use_id);
    }
    if (isAgent) {
      agentCalls += 1;
      startTicker($);
    }
    if (typeof agentId === 'string' && agentId !== '') {
      await noteActivity($, toolLine(tool, e));
      startTicker($);
    }
    const call = liveToolCall(e as never);
    await moveLive($, (state) => toolStarted(state, call));
    try {
      const result = await next(e);
      if (isRefreshTool(tool, input)) await refresh($);
      if (isGitPush(tool, input.command)) await watchAfterPush($);
      return result;
    } finally {
      if (isAgent) agentCalls = Math.max(0, agentCalls - 1);
      await moveLive($, (state) => toolEnded(state, call));
    }
  }).catch(($, e, next) => next(e));

  on('tool.call', { tool: ['Edit', 'Write', 'NotebookEdit'] }, async ($, e, next) => {
    const result = await next(e);
    if (!isDenied(result)) return result;
    const allowed = await allowRuleStopOnce($, e.tool_use_id);
    if (allowed === null || !(await stopAllowedOnce($, allowed))) return result;
    return retryAllowedOnce($, allowed, () => next(e));
  }).catch(($, e, next) => next(e));

  on('turn.start', async ($, e, next) => {
    learnSurface(e);
    await followRoot($);
    if (live && !e.agentId) {
      const now = await $.clock.now();
      await moveLive($, (state) => turnStarted(state, e.turnId, now));
    }
    return next(e);
  }).catch(($, e, next) => next(e));

  on('session.append', async ($, e, next) => {
    const result = await next(e);
    if (live && typeof e.agentId === 'string' && e.agentId !== '') {
      await noteActivity($, activityLine(e.message));
      startTicker($);
    }
    return result;
  }).catch(($, e, next) => next(e));

  on('turn.complete', async ($, e, next) => {
    if (!e.agentId) {
      await endCheckWithTurn($);
      await moveLive($, turnEnded);
    }
    const result = await next(e);
    if (!live && !e.agentId) await recheckRoot($);
    if (live) {
      await refresh($);
      if (e.agentId === undefined) $.clock.after(AFTER_TURN_MS, () => void refresh($));
    }
    return result;
  }).catch(($, e, next) => next(e));

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    learnSurface(e);
    const status = await read($, statusAtom);
    const tray = await read($, onboardPendingAtom);
    if (tray && !status?.on && e.surface === 'desktop' && !e.props.hasSurvey) {
      const engine = await next(e);
      const ui = $.ui.resolve(e) as Elements['desktop'];
      const { Box } = ui;
      return (
        <Box flexDirection="column">
          {drawOnboardTray(ui, tray, trayActions($, tray))}
          {isBlank(engine) ? null : (engine as RenderElement)}
        </Box>
      );
    }
    if (!status?.on || e.props.hasSurvey) return next(e);
    if (e.surface === 'desktop') {
      const band = await desktopBandOf($, {
        columns: e.props.bodyColumns,
        maxRows: e.props.maxRows,
      });
      const engine = await next(e);
      const ui = $.ui.resolve(e) as Elements['desktop'];
      const { Box } = ui;
      return (
        <Box flexDirection="column">
          {drawDesktopBand(ui, band, (await read($, tickAtom)) ?? 0, desktopActions($))}
          {isBlank(engine) ? null : (engine as RenderElement)}
        </Box>
      );
    }
    const layout = layoutBand(
      await read($, snapshotAtom),
      { columns: e.props.bodyColumns, maxRows: e.props.maxRows },
      {
        now: await read($, nowAtom),
        surface: e.surface === 'desktop' ? 'desktop' : 'terminal',
        turnStartedAt: (await liveState($)).turnStartedAt,
        unavailable: (await read($, unavailableAtom)) === true,
        live: await liveState($),
        journey: await bandViewOf($),
      },
      readBandVisibility(
        { minimised: await read($, minimisedAtom), hidden: await read($, hiddenAtom) },
        await read($, closedAtom),
      ),
    );
    const others = await next(e);
    const drawn = drawBand($, e, layout);
    const { Box } = $.ui.resolve(e);
    return (
      <Box flexDirection="column">
        {drawn}
        {isBlank(others) ? null : (others as RenderElement)}
      </Box>
    );
  });

  on('ui.close', async ($, e, next) => {
    if (e.id === PANE_ID) await update($, paneOpenAtom, () => false);
    return next(e);
  }).catch(($, e, next) => next(e));

  on('ui.render', { component: 'Pane' }, async ($, e, next) => {
    if (e.requestId !== PANE_ID) return next(e);
    const status = await read($, statusAtom);
    if (!status?.on) return next(e);
    const journey = await journeyLedgerOf(
      $,
      await read($, paneTabAtom),
      await read($, snapshotAtom),
    );
    if (e.surface === 'desktop') {
      const snapshot = await read($, snapshotAtom);
      const tab = await read($, paneTabAtom);
      const ledger: DesktopLedger = journey
        ? { kind: 'onboarding', ledger: journey }
        : buildDesktopLedger({
            snapshot,
            unbound: (await read($, unboundAtom)) === true,
            unavailable: (await read($, unavailableAtom)) === true,
            tab,
            now: (await read($, nowAtom)) ?? 0,
            specText: tab === 'table' ? await specTextOf($, snapshot) : null,
            live: await liveState($),
            decisionsAll: (await read($, decisionsAllAtom)) === true,
            openedDecision:
              tab === 'decisions'
                ? await openedDecisionOf($, snapshot, (await read($, decisionOpenAtom)) ?? null)
                : null,
          });
      return drawDesktopLedger(
        $.ui.resolve(e) as Elements['desktop'],
        ledger,
        {
          sides: (await read($, sidesAtom)) === true,
          seat: (await read($, tableSeatAtom)) ?? null,
          decision: (await read($, decisionOpenAtom)) ?? null,
        },
        ledgerActions($),
      );
    }
    const view = journey
      ? journeyPaneView(journey)
      : buildPaneView(await read($, snapshotAtom), await read($, paneTabAtom), {
          seat: await read($, tableSeatAtom),
          now: await read($, nowAtom),
          columns: e.props.bodyColumns,
        });
    const ui = $.ui.resolve(e);
    const { Box, Text, Button } = ui;
    const Link = 'Link' in ui ? ui.Link : null;
    const draw = (line: TableLine) => {
      const link = line.find((segment) => segment.href);
      return link?.href && Link ? (
        <Link href={link.href}>{link.text.trim()}</Link>
      ) : (
        drawLine(Text, line)
      );
    };
    const table = view.table;
    const Svg = e.surface === 'desktop' && 'Svg' in ui ? ui.Svg : null;
    return (
      <Box flexDirection="column">
        <Text dimColor>{view.subtitle}</Text>
        <Box flexDirection="row">
          {view.tabs.map((tab) => (
            <Button
              key={tab.key}
              variant={tab.selected ? 'primary' : undefined}
              onPress={() => void pickTab($, tab.id)}
            >
              {tab.selected ? `${tab.label} (shown)` : tab.label}
            </Button>
          ))}
        </Box>
        {view.lines.map((text) => (
          <Text wrap="wrap">{text}</Text>
        ))}
        {view.rows.map(draw)}
        {table ? (
          <Box flexDirection="column">
            {Svg ? (
              <Svg source={table.svg.source} alt={table.svg.alt} width={160} height={160} />
            ) : (
              table.ring.map(draw)
            )}
            {table.seats.map(draw)}
            <Box flexDirection="row">
              {table.buttons.map((seat) => (
                <Button
                  key={seat.key}
                  variant={seat.selected ? 'primary' : undefined}
                  onPress={() => void update($, tableSeatAtom, () => seat.role)}
                >
                  {seat.label}
                </Button>
              ))}
            </Box>
            {table.detail.map(draw)}
            {table.rulings.map(draw)}
          </Box>
        ) : null}
      </Box>
    );
  });

  on('ui.render', { component: 'ToolUse' }, async ($, e, next) => {
    if (isExpertsCall(e.props.tool, e.props.input)) {
      const status = await read($, statusAtom);
      if (!status?.on) return next(e);
      const snapshot = await read($, snapshotAtom);
      const cards = await read($, tableCardsAtom);
      const table = snapshot?.table ?? null;
      if (
        !table ||
        snapshot?.lane === 'fast' ||
        cards?.[cardKey(snapshot)] !== e.props.tool_use_id
      ) {
        return next(e);
      }
      const { Box, Text } = $.ui.resolve(e);
      return (
        <Box flexDirection="column">
          {tableCardLines(table, await read($, nowAtom)).map((line) => drawLine(Text, line))}
        </Box>
      );
    }
    const call = paqadCall(e.props.tool, e.props.input);
    if (!call || rawCalls.has(e.props.tool_use_id)) return next(e);
    const status = await read($, statusAtom);
    if (!status?.on) return next(e);
    const chip = chipFor(call, e.props, await read($, snapshotAtom));
    if (!chip) return next(e);
    const { Text } = $.ui.resolve(e);
    return drawLine(Text, chipLine([chip]), 'truncate');
  });

  on('ui.render', { component: 'ToolGroup' }, async ($, e, next) => {
    const status = await read($, statusAtom);
    if (!status?.on) return next(e);
    const holdsExperts = e.props.calls.some((call) => isExpertsCall(call.tool, call.input));
    if (holdsExperts || e.props.isExpanded) {
      for (const call of e.props.calls) rawCalls.add(call.tool_use_id);
      return e.props.isExpanded ? next(e) : next({ ...e, props: { ...e.props, isExpanded: true } });
    }
    const snapshot = await read($, snapshotAtom);
    const chips: Chip[] = [];
    let others = 0;
    for (const call of e.props.calls) {
      const parsed = paqadCall(call.tool, call.input);
      const chip = parsed ? chipFor(parsed, call, snapshot) : null;
      if (chip) chips.push(chip);
      else others += 1;
    }
    if (chips.length === 0) return next(e);
    const engine = others > 0 ? await next(e) : null;
    const { Box, Text } = $.ui.resolve(e);
    return (
      <Box flexDirection="column">
        {drawLine(Text, chipLine(chips))}
        {engine === null || isBlank(engine) ? null : (engine as RenderElement)}
      </Box>
    );
  });

  on('ui.render', { component: 'Spinner' }, async ($, e, next) => {
    const status = await read($, statusAtom);
    const word = status?.on ? spinnerWord(await read($, snapshotAtom)) : null;
    return word ? next({ ...e, props: { ...e.props, word } }) : next(e);
  });

  on('ui.render', { component: 'SessionMode' }, async ($, e, next) => {
    const status = await read($, statusAtom);
    const mode = status?.on ? laneMode(await read($, snapshotAtom)) : null;
    return mode && !e.props.modes.includes(mode)
      ? next({ ...e, props: { ...e.props, modes: [...e.props.modes, mode] } })
      : next(e);
  });

  on('ui.render', { component: 'CommandOutput' }, async ($, e, next) => {
    if (e.props.isErrored || !isReceiptCommand(e.props.command, e.props.args)) return next(e);
    const status = await read($, statusAtom);
    if (!status?.on) return next(e);
    const card = receiptCard(e.props.text, (await read($, snapshotAtom))?.verdict ?? null);
    if (!card) return next(e);
    const { Box, Text } = $.ui.resolve(e);
    return <Box flexDirection="column">{card.map((line) => drawLine(Text, line))}</Box>;
  });

  on('ui.render', { component: 'AskUserQuestion' }, async ($, e, next) => {
    const status = await read($, statusAtom);
    const at = live;
    if (!status?.on || !at || isOwnQuestion(e.props.questions)) return next(e);
    const texts = questionTexts(e.props.questions);
    const pending = (await read($, snapshotAtom))?.decisions.pending ?? [];
    const decision = matchPending(texts, pending);
    const path = decision ? pendingPacketPath(at.root, decision.id) : null;
    const rows = path ? evidenceRows(await readText($, path)) : [];
    const shown = evidenceCard(rows, evidenceRowLimit(e.surface));
    const rated = matchRated(texts, pending);
    const found = rated ? await ratedCard($, at.root, rated.id) : null;
    const card = found !== null && cardFits(found, e.surface, shown.length) ? found : null;
    const engine = await next(e);
    if (shown.length === 0 && card === null) return engine;
    const { Box, Text, Button } = $.ui.resolve(e);
    return (
      <Box flexDirection="column">
        {shown.map((line) => drawLine(Text, line, 'truncate'))}
        {card && rated ? (
          <Box key="paqad-card" flexDirection="column">
            {cardLines(card).map((line) => drawLine(Text, line, 'truncate'))}
            <Box flexDirection="row" columnGap="sm">
              <Button key="paqad-card-compare" onPress={() => void compareReasons($, rated.id)}>
                {CARD_COMPARE}
              </Button>
              <Button
                plain
                dimColor
                key="paqad-card-all"
                onPress={() => void showLedger($, 'decisions').then(() => syncTick($))}
              >
                {CARD_ALL_REASONS}
              </Button>
            </Box>
          </Box>
        ) : null}
        {engine as RenderElement}
      </Box>
    );
  });
};
