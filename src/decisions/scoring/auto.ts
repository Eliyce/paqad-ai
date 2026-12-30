import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { PATHS } from '@/core/constants/paths.js';
import { resolveFrameworkConfig } from '@/core/framework-config.js';
import type { PendingContractDecision } from '@/decisions/authoring.js';

import { STAR_BAR } from './lenses.js';
import { evaluateSensitive } from './sensitive.js';

export const AUTO_SNAPSHOT_FILE = join(PATHS.EVIDENCE_LEDGER_DIR, 'decision-auto.json');

export function autoDecisionsEnabled(
  projectRoot: string,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return resolveFrameworkConfig(projectRoot, env).decisions.auto === true;
}

function readSnapshots(projectRoot: string): Record<string, boolean> {
  const path = join(projectRoot, AUTO_SNAPSHOT_FILE);
  if (!existsSync(path)) return {};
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

export interface AutoVerdict {
  eligible: boolean;
  kind?: 'rated' | 'fixed';
  reason?: string;
  pick?: string;
}

const refuse = (reason: string): AutoVerdict => ({ eligible: false, reason });

export function autoEligibility(
  projectRoot: string,
  packet: PendingContractDecision,
  env: NodeJS.ProcessEnv = process.env,
): AutoVerdict {
  if (!autoAppliesToChange(projectRoot, packet.change, env)) {
    return refuse('Auto is off, or it was switched on after this change started.');
  }
  if (packet.earlier_check?.status === 'required') {
    return refuse('Earlier answers have to be checked first.');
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
    return refuse('The question is not rated, so a person answers.');
  }
  if (!packet.scores || !pick || !packet.scores[pick]) {
    return refuse('The question has no rated first option, so a person answers.');
  }
  if (packet.sensitive?.sensitive === true) {
    return refuse('The question is sensitive, so only a person answers.');
  }
  if (packet.adjudication?.status !== 'done') {
    return refuse('The Adjudicator has not checked the stars yet.');
  }
  if (packet.retries?.independence?.independent === false) {
    return refuse(
      `The retry could not be proven independent (${packet.retries.independence.reasons.join(' ')}), so a person answers.`,
    );
  }
  if (!packet.score_check.rated_by) {
    return refuse(
      'The first rating could not be proven to come from a different agent, so a person answers.',
    );
  }
  const stars = packet.scores[pick].stars;
  if (stars < STAR_BAR) {
    return refuse(
      `The best option has ${stars} stars, below the bar of ${STAR_BAR}, so a person answers.`,
    );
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
  return { eligible: true, kind: 'rated', pick };
}
