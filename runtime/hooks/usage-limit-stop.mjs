#!/usr/bin/env node

import process from 'node:process';

import { logHookFailure } from './lib/hook-log.mjs';
import { refreshHudFromHook } from './lib/hud-snapshot.mjs';
import {
  hookStandsDown,
  isPaqadDisabled,
  parseHookPayload,
  resolveProjectRoot,
} from './lib/paqad-disabled.mjs';

const HOOK = 'usage-limit-stop';

export async function handleUsageLimitHook(input, at = new Date(), load = (href) => import(href)) {
  let projectRoot = null;
  try {
    const payload = parseHookPayload(input);
    projectRoot = resolveProjectRoot(process.env, payload);
    if (isPaqadDisabled(projectRoot) || hookStandsDown(payload)) return null;
    const url = new URL('../../dist/stage-evidence/usage-stop.js', import.meta.url);
    const { handleUsageHook } = await load(url.href);
    return handleUsageHook(projectRoot, input, at);
  } catch (error) {
    if (projectRoot) logHookFailure(projectRoot, HOOK, error, 'recording a usage-limit stop');
    return null;
  }
}

function isMain() {
  const entry = process.argv[1] ?? '';
  return entry.replace(/\\/g, '/').endsWith(`/${HOOK}.mjs`);
}

if (isMain()) {
  const at = new Date();
  let done = false;
  const chunks = [];
  const run = () => {
    if (done) return;
    done = true;
    const text = Buffer.concat(chunks).toString('utf8');
    handleUsageLimitHook(text, at)
      .then(async (result) => {
        if (result && result.action !== 'ignored' && result.action !== 'not-a-usage-limit') {
          await refreshHudFromHook(text, HOOK);
        }
      })
      .catch(() => {})
      .finally(() => process.exit(0));
  };
  process.stdin.on('data', (chunk) => chunks.push(chunk));
  process.stdin.on('end', run);
  process.stdin.on('error', run);
  process.stdin.resume();
}
