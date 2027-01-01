import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { PATHS } from '@/core/constants/paths.js';
import { resolveFrameworkConfig } from '@/core/framework-config.js';
import type { PendingContractDecision } from '@/decisions/authoring.js';

import { independenceOf } from './agent-roles.js';
import { PRIVACY_LENSES, STAR_BAR } from './lenses.js';
import { retryStatus } from './retries.js';
import { evaluateSensitive } from './sensitive.js';
import type { PacketScores } from './types.js';

export const AUTO_SNAPSHOT_FILE = join(PATHS.EVIDENCE_LEDGER_DIR, 'decision-auto.json');

export function autoDecisionsEnabled(
  projectRoot: string,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return resolveFrameworkConfig(projectRoot, env).decisions.auto === true;
}

function readSnapshots(projectRoot: string): Record<string, boolean> {
  const path = join(projectRoot, AUTO_SNAPSHOT_FILE);
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as Record<string, boolean>;
  } catch {
    return {};
  }
}

export function recordAutoAtStart(projectRoot: string, change: string): void {
  const snapshots = readSnapshots(projectRoot);
  if (change in snapshots) return;
  const path = join(projectRoot, AUTO_SNAPSHOT_FILE);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(
    path,
    `${JSON.stringify({ ...snapshots, [change]: autoDecisionsEnabled(projectRoot) }, null, 2)}\n`,
  );
}

export function autoAppliesToChange(
  projectRoot: string,
  change: string | null | undefined,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (!change || !autoDecisionsEnabled(projectRoot, env)) return false;
  return readSnapshots(projectRoot)[change] === true;
}

export const AUTO_OFF_REASON = 'Auto is off, or it was switched on after this change started.';

export const NOT_SEPARATE_REASON =
  'An agent that works on the spec raised this question itself, so only a person answers.';

export interface AutoVerdict {
  eligible: boolean;
  kind?: 'rated' | 'fixed';
  reason?: string;
  pick?: string;
  last_check_due?: true;
}

function belowBarReason(packet: PendingContractDecision, stars: number): string {
  const { retriesUsed, retriesLeft } = retryStatus(packet.scores, packet.retries);
  const rated = retriesUsed === 0 ? 'at the first rating' : `after ${retriesUsed} retries`;
  const end = retriesLeft === 0 ? ' No retry is left, so a person answers.' : '';
  return `The best option has ${stars} stars ${rated}, below the bar of ${STAR_BAR}.${end}`;
}

function ratedOnPrivacy(scores: PacketScores): boolean {
  return Object.values(scores).every((option) =>
    PRIVACY_LENSES.every((number) => option.lenses.some((entry) => entry.lens === number)),
  );
}

const refuse = (reason: string): AutoVerdict => ({ eligible: false, reason });

export function autoEligibility(
  projectRoot: string,
  packet: PendingContractDecision,
  env: NodeJS.ProcessEnv = process.env,
): AutoVerdict {
  if (!autoAppliesToChange(projectRoot, packet.change, env)) {
    return refuse(AUTO_OFF_REASON);
  }
  if (packet.earlier_check?.status === 'required') {
    return refuse('Earlier answers have to be checked first.');
  }
  if (packet.search_not_separate === true) {
    return refuse(NOT_SEPARATE_REASON);
  }
  const pick = packet.recommendation ?? undefined;
  if (packet.fixed === true) {
    if (!pick) return refuse('A fixed question with no recommendation is asked of a person.');
    const rows = evaluateSensitive({ category: packet.category }).rows;
    if (rows.length > 0)
      return refuse(`It is sensitive (${rows.join(', ')}), so a person answers.`);
    return { eligible: true, kind: 'fixed', pick };
  }
  if (packet.score_check?.status !== 'done' || packet.score_check.not_rated !== undefined) {
    return refuse('The question is not rated.');
  }
  if (!packet.scores || !pick || !packet.scores[pick]) {
    return refuse('The question has no rated first option.');
  }
  if (packet.sensitive?.sensitive === true) {
    return refuse('The question is sensitive, so only a person answers.');
  }
  if (!ratedOnPrivacy(packet.scores)) {
    return refuse(
      'This rating was made before the two privacy points existed, so a person answers.',
    );
  }
  const independence = independenceOf(packet);
  if (!independence.independent) {
    return refuse(`${independence.reasons.join(' ')} So a person answers.`);
  }
  const stars = packet.scores[pick].stars;
  if (stars < STAR_BAR) {
    return refuse(belowBarReason(packet, stars));
  }
  const again = evaluateSensitive(
    {
      category: packet.category,
      undoClass: packet.undo_class?.class,
      scores: packet.scores,
      pickedKey: pick,
    },
    packet.sensitive,
  );
  if (again.sensitive) {
    return refuse(`The option about to be taken is sensitive (${again.rows.join(', ')}).`);
  }
  if (packet.adjudication?.status !== 'done') {
    return {
      ...refuse('The Adjudicator has not checked the stars yet.'),
      last_check_due: true,
    };
  }
  return { eligible: true, kind: 'rated', pick };
}
