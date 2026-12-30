import { readPendingContractPacket } from '@/decisions/authoring.js';

import { lensByNumber } from './lenses.js';
import { MAX_RETRIES, retryStatus } from './retries.js';
import type { OptionScore, PacketRetries, PacketScores } from './types.js';

export const ASSESSOR_BATCH_SIZE = 4;

export interface BriefLens {
  lens: number;
  name: string;
  score: number | null;
  reason: string;
  missed: string[];
}

export interface BriefOption {
  option_key: string;
  label: string;
  stars: number;
  lenses: BriefLens[];
}

export interface BriefRound {
  round: number;
  changed: Record<string, string>;
  options: BriefOption[];
}

export interface RetryBrief {
  id: string;
  question: string;
  context: string;
  retry_number: number;
  retries_left: number;
  below_the_bar: string[];
  options: BriefOption[];
  history: BriefRound[];
  replaced: { option_key: string; label: string; why: string; round: number; stars: number }[];
  how: string[];
}

function lensRows(score: OptionScore): BriefLens[] {
  return score.lenses.map((entry) => ({
    lens: entry.lens,
    name: lensByNumber(entry.lens)?.name ?? `Lens ${entry.lens}`,
    score: entry.score,
    reason: entry.reason,
    missed: entry.missed,
  }));
}

function optionRows(scores: PacketScores, labels: Map<string, string>): BriefOption[] {
  return Object.entries(scores).map(([key, score]) => ({
    option_key: key,
    label: labels.get(key) ?? key,
    stars: score.stars,
    lenses: lensRows(score),
  }));
}

export function needsAssessor(
  scores: PacketScores | undefined,
  retries: PacketRetries | undefined,
) {
  return scores !== undefined && retryStatus(scores, retries).needsRetry;
}

export function assessorBatches(ids: readonly string[]): string[][] {
  const batches: string[][] = [];
  for (let index = 0; index < ids.length; index += ASSESSOR_BATCH_SIZE) {
    batches.push(ids.slice(index, index + ASSESSOR_BATCH_SIZE));
  }
  return batches;
}

export function retryBrief(projectRoot: string, id: string): RetryBrief {
  const packet = readPendingContractPacket(projectRoot, id);
  if (packet === null) {
    throw new Error(`Pending decision ${id} not found, or it is not a packet that can be rated.`);
  }
  if (packet.scores === undefined) {
    throw new Error(`${id} has no first rating yet. The agent that raised it rates it first.`);
  }
  const status = retryStatus(packet.scores, packet.retries);
  if (!status.needsRetry) {
    throw new Error(
      status.exhausted
        ? `${id} used its ${MAX_RETRIES} retries. The top rated option stands and a person decides.`
        : `${id} has every option at 4 stars or more, so no retry starts.`,
    );
  }
  const labels = new Map(packet.options.map((option) => [option.option_key, option.label]));
  for (const old of packet.retries?.replaced ?? []) labels.set(old.option_key, old.label);
  return {
    id,
    question: packet.title,
    context: packet.context,
    retry_number: status.retriesUsed + 1,
    retries_left: status.retriesLeft,
    below_the_bar: status.belowBar,
    options: optionRows(packet.scores, labels),
    history: (packet.retries?.rounds ?? []).map((round) => ({
      round: round.round,
      changed: round.changed,
      options: optionRows(round.scores, labels),
    })),
    replaced: (packet.retries?.replaced ?? []).map((entry) => ({
      option_key: entry.option_key,
      label: entry.label,
      why: entry.why,
      round: entry.round,
      stars: entry.stars,
    })),
    how: [
      'Find what holds each option below 4 stars. Improve it, replace it, or combine the strong parts of two.',
      'Rate every option again on all 12 lenses with yes or no answers, a reason, a short line and evidence.',
      'Say what changed in each option that rates higher, or point to new evidence. The script refuses a higher score with neither.',
      `Hand the file to paqad-ai decision score ${id} <file>. Never write a score, a recommendation or Recommended by.`,
      'Building is free and code is a cost. Never argue from how long an option takes to build.',
    ],
  };
}
