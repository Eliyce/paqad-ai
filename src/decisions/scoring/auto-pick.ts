import { currentDisplayName } from '@/bundle/current.js';
import {
  readPendingContractPacket,
  resolvePendingDecision,
  type ResolvedContractDecision,
} from '@/decisions/authoring.js';

import type { SpecLineWriter } from '@/decisions/spec-line-writer.js';

import { AUTO_OFF_REASON, autoAppliesToChange } from './auto.js';
import { LENS_VERSION } from './lenses.js';
import { decisionRoad, type NextStep } from './road.js';

export const AUTO_AGENT = 'paqad-auto';

export interface AutoPickOptions {
  model?: string;
  env?: NodeJS.ProcessEnv;
  specLines?: SpecLineWriter;
}

export type AutoPickResult =
  | { taken: true; id: string; chosen: string; path: string; packet: ResolvedContractDecision }
  | { taken: false; id: string; reason: string; next_step?: NextStep };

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
  if (!autoAppliesToChange(projectRoot, packet.change, options.env)) {
    return { taken: false, id, reason: AUTO_OFF_REASON };
  }
  const { step, next, reason, pick } = decisionRoad(projectRoot, packet, options.env);
  if (step !== 'auto' || !pick) {
    return { taken: false, id, reason: reason ?? next, next_step: { step, next } };
  }
  const why =
    packet.fixed === true
      ? 'Fixed rule, not rated'
      : (packet.recommendation_text ?? 'Best rated option');
  const resolved = resolvePendingDecision(
    projectRoot,
    id,
    pick,
    `Decided by ${currentDisplayName()} (AI). ${why}`,
    {
      change: packet.change ?? null,
      byAuto: true,
      ...(options.specLines ? { specLines: options.specLines } : {}),
      decidedBy: {
        kind: 'ai',
        agent: AUTO_AGENT,
        ...(options.model ? { model: options.model } : {}),
        lens_version: LENS_VERSION,
      },
    },
  );
  return { taken: true, id, chosen: pick, path: resolved.path, packet: resolved.packet };
}
