#!/usr/bin/env node

import { canonicalAgentName } from './lib/bundle-config.mjs';
import process from 'node:process';

import { isDirectEntry } from './lib/direct-entry.mjs';
import {
  appendHooksLog,
  hookStandsDown,
  isPaqadDisabled,
  parseHookPayload,
  resolveProjectRoot,
} from './lib/paqad-disabled.mjs';
import { hookDisplayName } from './lib/display-name.mjs';

const DISPLAY_NAME = hookDisplayName();

const PAQAD_AGENT = /^(?:paqad:)?paqad-/;
const STAGE_END_DEVELOPMENT = /\bstage\s+end\s+development\b/;

async function sliceEndRefusal(payload) {
  const agentId = typeof payload?.agent_id === 'string' ? payload.agent_id.trim() : '';
  const command = payload?.tool_input?.command;
  if (agentId === '' || typeof command !== 'string' || !STAGE_END_DEVELOPMENT.test(command)) {
    return 0;
  }
  let projectRoot;
  try {
    projectRoot = resolveProjectRoot(process.env, payload);
    if (isPaqadDisabled(projectRoot) || hookStandsDown(payload)) return 0;
    const distUrl = new URL('../../dist/stage-evidence/completion-deferred.js', import.meta.url);
    const { sliceEndCommandRefusal } = await import(distUrl.href);
    const message = sliceEndCommandRefusal({
      projectRoot,
      sessionId: typeof payload?.session_id === 'string' ? payload.session_id : null,
      agentId,
      command,
    });
    if (message === null) return 0;
    appendHooksLog(projectRoot, `stage-agent-write-guard: refused stage end agent=${agentId}`);
    process.stderr.write(`**▸ ${DISPLAY_NAME}** · ${message}\n`);
    return 2;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    process.stderr.write(
      `[${DISPLAY_NAME}] the slice check for stage end development could not run (${reason}), so the command is blocked.\n`,
    );
    return 2;
  }
}

export async function main(input) {
  const payload = parseHookPayload(input);
  const refused = await sliceEndRefusal(payload);
  if (refused !== 0) return refused;
  const agentType = typeof payload?.agent_type === 'string' ? payload.agent_type.trim() : '';
  if (!PAQAD_AGENT.test(canonicalAgentName(agentType, resolveProjectRoot(process.env)))) return 0;
  let projectRoot;
  try {
    projectRoot = resolveProjectRoot(process.env, payload);
    if (isPaqadDisabled(projectRoot) || hookStandsDown(payload)) return 0;
    const distUrl = new URL('../../dist/stage-isolation/bash-write-guard.js', import.meta.url);
    const { formatStageAgentWriteSummary, stageAgentWriteDecision } = await import(distUrl.href);
    const decision = stageAgentWriteDecision({
      projectRoot,
      agentType,
      agentId: payload?.agent_id,
      toolName: payload?.tool_name,
      command: payload?.tool_input?.command,
      cwd: typeof payload?.cwd === 'string' && payload.cwd.trim() !== '' ? payload.cwd : undefined,
    });
    if (!decision.blocked) return 0;
    appendHooksLog(
      projectRoot,
      `stage-agent-write-guard: blocked agent=${decision.agent} target=${decision.target ?? 'unresolved'}`,
    );
    process.stderr.write(`${formatStageAgentWriteSummary(decision)}\n`);
    return 2;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    try {
      if (projectRoot)
        appendHooksLog(projectRoot, `stage-agent-write-guard: failed closed: ${reason}`);
    } catch {}
    process.stderr.write(
      `[${DISPLAY_NAME}] write check for ${agentType} could not run (${reason}), so the command is blocked.\n`,
    );
    return 2;
  }
}

if (isDirectEntry(import.meta.url)) {
  let input = '';
  process.stdin.on('data', (chunk) => {
    input += chunk;
  });
  process.stdin.on('end', () => {
    main(input).then((code) => process.exit(code));
  });
  process.stdin.resume();
}
