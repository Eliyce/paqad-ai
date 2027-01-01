import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { NATIVE_HOOK_EVENTS } from '@/adapters/shared/paqad-hooks.js';
import { PATHS } from '@/core/constants/paths.js';

export function hostStartsAgents(projectRoot: string): boolean {
  let adapter: unknown;
  try {
    const text = readFileSync(join(projectRoot, PATHS.ONBOARDING_MANIFEST), 'utf8');
    adapter = (JSON.parse(text) as { adapter?: unknown }).adapter;
  } catch {
    return true;
  }
  if (typeof adapter !== 'string') return true;
  return NATIVE_HOOK_EVENTS[adapter]?.nativeEvent['subagent-start'] !== undefined;
}
