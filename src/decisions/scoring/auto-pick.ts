import { currentDisplayName } from '@/bundle/current.js';
import {
  readPendingContractPacket,
  resolvePendingDecision,
  type ResolvedContractDecision,
} from '@/decisions/authoring.js';

import { autoEligibility } from './auto.js';
import { LENS_VERSION } from './lenses.js';

export const AUTO_AGENT = 'paqad-auto';

export interface AutoPickOptions {
  model?: string;
  env?: NodeJS.ProcessEnv;
}

export type AutoPickResult =
  | { taken: true; id: string; chosen: string; path: string; packet: ResolvedContractDecision }
  | { taken: false; id: string; reason: string };

export function takeAutoPick(
  projectRoot: string,
  id: string,
  options: AutoPickOptions = {},
): AutoPickResult {
  const packet = readPendingContractPacket(projectRoot, id);
  if (packet === null) {
    return {
      taken: false,
      id,
      reason: 'The question is not waiting, or it cannot be answered here.',
    };
  }
  const verdict = autoEligibility(projectRoot, packet, options.env);
  if (!verdict.eligible || !verdict.pick) {
    return { taken: false, id, reason: verdict.reason ?? 'Not eligible.' };
  }
  const why =
    verdict.kind === 'fixed'
      ? 'Fixed rule, not rated'
      : (packet.recommendation_text ?? 'Best rated option');
  const resolved = resolvePendingDecision(
    projectRoot,
    id,
    verdict.pick,
    `Decided by ${currentDisplayName()} (AI). ${why}`,
    {
      change: packet.change ?? null,
      decidedBy: {
        kind: 'ai',
        agent: AUTO_AGENT,
        ...(options.model ? { model: options.model } : {}),
        lens_version: LENS_VERSION,
      },
    },
  );
  return { taken: true, id, chosen: verdict.pick, path: resolved.path, packet: resolved.packet };
}
