import { readContractDecisions, type PendingContractDecision } from '@/decisions/authoring.js';
import { buildQuestionBlock, type QuestionBlock } from '@/decisions/earlier-answers.js';
import {
  assessorBatches,
  improverBatches,
  nextAgentFor,
  needsAssessor,
  needsImprover,
} from '@/decisions/scoring/retry-brief.js';
import { readChangeConstants } from '@/feature-evidence/feature-record.js';
import { featureChangeKey } from '@/feature-evidence/paths.js';

import { readPipelineConfig } from './config.js';
import { readExperts } from './run-store.js';

export const ROUND_BATCH_SIZE = 4;

export interface RoundPacket {
  id: string;
  category: string;
  title: string;
  recommendation: string | null;
  earlier_check_required?: true;
  needs_rating?: true;
  needs_assessor?: true;
  needs_improver?: true;
  next_agent?: 'assessor' | 'improver';
  next?: string;
  question?: QuestionBlock;
}

export interface RoundMergedClaim {
  target: string;
  merged_claim: string;
}

export interface QuestionRound {
  change: string;
  opener: string | null;
  merged: RoundMergedClaim[];
  packets: RoundPacket[];
  batches: string[][];
  assessor_batches: string[][];
  improver_batches: string[][];
}

export function questionRoundAhead(projectRoot: string, dirName: string): boolean {
  if (readChangeConstants(projectRoot, dirName).lane === 'fast') return false;
  return readPipelineConfig(projectRoot).enabled;
}

export function roundOpener(merged: readonly RoundMergedClaim[]): string | null {
  if (merged.length === 0) return null;
  const points = merged.length === 1 ? 'point' : 'points';
  return [
    `The experts agreed on ${merged.length} ${points} after merging overlaps`,
    '',
    '<details>',
    '<summary>What they agreed on</summary>',
    '',
    ...merged.map((entry) => `- ${entry.target}: ${entry.merged_claim}`),
    '',
    '</details>',
  ].join('\n');
}

export function mergedClaims(projectRoot: string, dirName: string): RoundMergedClaim[] {
  const conflicts = readExperts(projectRoot, dirName)?.synthesis?.conflicts ?? [];
  return conflicts
    .filter((conflict) => conflict.ruling === 'compatible' && conflict.merged_claim)
    .map((conflict) => ({ target: conflict.target, merged_claim: conflict.merged_claim! }));
}

function earlierCheckFields(packet: PendingContractDecision): Partial<RoundPacket> {
  if (packet.earlier_check?.status === 'required') {
    return {
      earlier_check_required: true,
      next: `Before asking, run paqad-ai decision check ${packet.id}, read up to 5 with --read where it lists titles, then run paqad-ai decision suggest ${packet.id}.`,
    };
  }
  return packet.suggestion ? { question: buildQuestionBlock(packet.id, packet) } : {};
}

function nextAgentFields(packet: PendingContractDecision): Partial<RoundPacket> {
  const agent = nextAgentFor(packet);
  if (agent === null) return {};
  return {
    next_agent: agent,
    next:
      agent === 'improver'
        ? `Start paqad-improver for ${packet.id}: it runs paqad-ai decision retry-brief ${packet.id}, then decision improve. A different agent rates it next.`
        : `Start paqad-assessor for ${packet.id}: it runs only paqad-ai decision rate-brief ${packet.id}, then decision score.`,
  };
}

export function pendingRoundPackets(projectRoot: string, dirName: string): RoundPacket[] {
  const change = featureChangeKey(dirName);
  return readContractDecisions(projectRoot)
    .filter(({ packet, status }) => status === 'pending' && packet.change === change)
    .map(({ packet }) => ({
      id: packet.id,
      category: packet.category,
      title: packet.title,
      recommendation: packet.recommendation,
      ...(packet.score_check?.status === 'required' ? { needs_rating: true as const } : {}),
      ...(needsAssessor(packet) ? { needs_assessor: true as const } : {}),
      ...(needsImprover(packet) ? { needs_improver: true as const } : {}),
      ...nextAgentFields(packet),
      ...earlierCheckFields(packet),
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
}

export function buildQuestionRound(projectRoot: string, dirName: string): QuestionRound {
  const merged = mergedClaims(projectRoot, dirName);
  const packets = pendingRoundPackets(projectRoot, dirName);
  const batches: string[][] = [];
  for (let index = 0; index < packets.length; index += ROUND_BATCH_SIZE) {
    batches.push(packets.slice(index, index + ROUND_BATCH_SIZE).map((packet) => packet.id));
  }
  return {
    change: featureChangeKey(dirName),
    opener: roundOpener(merged),
    merged,
    packets,
    batches,
    assessor_batches: assessorBatches(
      packets.filter((packet) => packet.needs_assessor).map((packet) => packet.id),
    ),
    improver_batches: improverBatches(
      packets.filter((packet) => packet.needs_improver).map((packet) => packet.id),
    ),
  };
}
