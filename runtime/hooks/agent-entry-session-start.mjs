#!/usr/bin/env node

import { rmSync } from 'node:fs';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import { clearAgentEntryMarkers, sentinelPath } from './lib/agent-entry-sentinel.mjs';
import {
  appendHooksLog,
  hookStandsDown,
  isProjectOnboarded,
  parseHookPayload,
  resolveProjectRoot,
} from './lib/paqad-disabled.mjs';
import { sessionIdFromStdin } from './lib/context-seam-emit.mjs';
import { mergeSessionStartOutput } from './lib/session-start-output.mjs';

function sourceFromStdin(input) {
  const parsed = parseHookPayload(input);
  return parsed && typeof parsed.source === 'string' ? parsed.source : undefined;
}

async function main(input) {
  const projectRoot = resolveProjectRoot(process.env, parseHookPayload(input));

  if (hookStandsDown(parseHookPayload(input))) return 0;

  try {
    rmSync(sentinelPath(projectRoot, sessionIdFromStdin(input)), { force: true });
    clearAgentEntryMarkers(projectRoot);
  } catch {}

  try {
    const abandonUrl = new URL('../../dist/feature-evidence/abandon.js', import.meta.url);
    const { closeAbandonedBundles } = await import(abandonUrl.href);
    closeAbandonedBundles(projectRoot);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    appendHooksLog(projectRoot, `session-start: abandoned close skipped: ${message}`);
  }

  try {
    const hostSessionId = sessionIdFromStdin(input);
    if (hostSessionId) {
      const distUrl = new URL('../../dist/rag-ledger/session.js', import.meta.url);
      const { persistLedgerSessionId } = await import(distUrl.href);
      persistLedgerSessionId(projectRoot, hostSessionId);

      const adoptUrl = new URL('../../dist/feature-evidence/adoption.js', import.meta.url);
      const { reconcileSessionControl } = await import(adoptUrl.href);
      reconcileSessionControl(projectRoot, hostSessionId);

      try {
        const releaseUrl = new URL(
          '../../dist/stage-evidence/completion-deferred.js',
          import.meta.url,
        );
        const { releaseStageAgentsAtSessionStart } = await import(releaseUrl.href);
        releaseStageAgentsAtSessionStart(projectRoot, hostSessionId, sourceFromStdin(input));
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        appendHooksLog(projectRoot, `session-start: stage agent release skipped: ${message}`);
      }

      const baselineUrl = new URL('../../dist/pipeline/dirty-baseline.js', import.meta.url);
      const { captureSessionDirtyBaseline } = await import(baselineUrl.href);
      await captureSessionDirtyBaseline(projectRoot, hostSessionId);
    }
  } catch {}

  await sessionHeartbeat(projectRoot, sessionIdFromStdin(input));
  await startHousekeeping(projectRoot);

  const missingAgents = await missingStageAgentsOutput(projectRoot);
  await refreshProjectFiles(projectRoot);

  let output = mergeSessionStartOutput(missingAgents, await teamConfigNotice(projectRoot));
  output = mergeSessionStartOutput(
    output,
    await lastUpdateNotice(projectRoot, sourceFromStdin(input)),
  );
  output = mergeSessionStartOutput(output, await designSignOffNotice(projectRoot));
  output = mergeSessionStartOutput(output, await rulesDriftNotice(projectRoot));
  output = mergeSessionStartOutput(output, await usageStopNotice(projectRoot));
  if (output) process.stdout.write(output);

  return 0;
}

async function sessionHeartbeat(projectRoot, sessionId) {
  if (!isProjectOnboarded(projectRoot)) return;
  try {
    const url = new URL('../../dist/health/heartbeat-files.js', import.meta.url);
    const { recordHookHeartbeat, sweepGoneHeartbeats } = await import(url.href);
    const removed = sweepGoneHeartbeats(projectRoot, sessionId);
    if (removed.length > 0) {
      appendHooksLog(projectRoot, `session-start: swept ended heartbeats: ${removed.join(', ')}`);
    }
    if (sessionId && process.env.CLAUDE_PROJECT_DIR) {
      recordHookHeartbeat(projectRoot, sessionId, { force: true });
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    appendHooksLog(projectRoot, `session-start: heartbeat sweep skipped: ${message}`);
  }
}

async function startHousekeeping(projectRoot) {
  if (!isProjectOnboarded(projectRoot)) return;
  try {
    const url = new URL('../../dist/feature-evidence/housekeeping.js', import.meta.url);
    const { scheduleHousekeeping } = await import(url.href);
    const cliPath = fileURLToPath(new URL('../../dist/cli/index.js', import.meta.url));
    const outcome = scheduleHousekeeping(projectRoot, cliPath);
    if (outcome.started) appendHooksLog(projectRoot, 'session-start: housekeeping started');
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    appendHooksLog(projectRoot, `session-start: housekeeping skipped: ${message}`);
  }
}

async function refreshProjectFiles(projectRoot) {
  if (!isProjectOnboarded(projectRoot)) return;
  try {
    const url = new URL('../../dist/stage-isolation/project-refresh.js', import.meta.url);
    const { refreshPaqadProjectFiles } = await import(url.href);
    const result = refreshPaqadProjectFiles(projectRoot);
    if (result.symlinks.length > 0) {
      appendHooksLog(
        projectRoot,
        `session-start: refresh skipped symlinks: ${result.symlinks.join(', ')}`,
      );
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const path = error && typeof error.path === 'string' ? error.path : projectRoot;
    appendHooksLog(projectRoot, `session-start: refresh failed at ${path}: ${message}`);
  }
}

async function missingStageAgentsOutput(projectRoot) {
  if (!process.env.CLAUDE_PROJECT_DIR || !isProjectOnboarded(projectRoot)) return null;
  try {
    const url = new URL('../../dist/stage-isolation/agent-availability.js', import.meta.url);
    const { stageDispatchStopHookOutput } = await import(url.href);
    return stageDispatchStopHookOutput(projectRoot);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    appendHooksLog(projectRoot, `session-start: stage agent check skipped: ${message}`);
    return null;
  }
}

async function teamConfigNotice(projectRoot) {
  if (!isProjectOnboarded(projectRoot)) return null;
  try {
    const url = new URL('../../dist/core/team-config-report.js', import.meta.url);
    const { teamConfigSessionStartText } = await import(url.href);
    return teamConfigSessionStartText(projectRoot);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    appendHooksLog(projectRoot, `session-start: team settings check skipped: ${message}`);
    return null;
  }
}

async function lastUpdateNotice(projectRoot, source) {
  if (!isProjectOnboarded(projectRoot)) return null;
  try {
    const url = new URL('../../dist/update/last-update.js', import.meta.url);
    const { takeLastUpdateSessionLine } = await import(url.href);
    return takeLastUpdateSessionLine(projectRoot, source);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    appendHooksLog(projectRoot, `session-start: last update notice skipped: ${message}`);
    return null;
  }
}

async function designSignOffNotice(projectRoot) {
  if (!isProjectOnboarded(projectRoot)) return null;
  try {
    const url = new URL('../../dist/hld/session.js', import.meta.url);
    const { waitingSignOffText } = await import(url.href);
    return waitingSignOffText(projectRoot);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    appendHooksLog(projectRoot, `session-start: design sign-off check skipped: ${message}`);
    return null;
  }
}

async function usageStopNotice(projectRoot) {
  if (!isProjectOnboarded(projectRoot)) return null;
  try {
    const url = new URL('../../dist/stage-evidence/usage-stop.js', import.meta.url);
    const { usageStopSessionStartText } = await import(url.href);
    return usageStopSessionStartText(projectRoot);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    appendHooksLog(projectRoot, `session-start: usage-limit stop check skipped: ${message}`);
    return null;
  }
}

async function rulesDriftNotice(projectRoot) {
  if (!isProjectOnboarded(projectRoot)) return null;
  try {
    const url = new URL('../../dist/rules-discovery/nudge.js', import.meta.url);
    const { rulesDriftSessionStartText } = await import(url.href);
    return rulesDriftSessionStartText(projectRoot);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    appendHooksLog(projectRoot, `session-start: rules drift check skipped: ${message}`);
    return null;
  }
}

let input = '';
process.stdin.on('data', (chunk) => {
  input += chunk;
});
process.stdin.on('end', () => {
  main(input).then((code) => process.exit(code));
});
process.stdin.resume();
