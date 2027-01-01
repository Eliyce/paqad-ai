import { readPendingContractPacket } from '@/decisions/authoring.js';
import { recordRatingAgentStart } from '@/decisions/rating-agents.js';
import { improveDecision } from '@/decisions/scoring/improve.js';
import { LENSES } from '@/decisions/scoring/lenses.js';
import { buildLensScore, summarize } from '@/decisions/scoring/score.js';
import { scoreDecision } from '@/decisions/scoring/score-check.js';
import type {
  CheckAnswer,
  LensRatingInput,
  OptionRatingInput,
  OptionScore,
  ScoreFileInput,
} from '@/decisions/scoring/types.js';

export const FILE_EVIDENCE = { kind: 'file' as const, path: 'package.json', line: 1 };

export function lensRating(
  lens: number,
  answers: CheckAnswer[] | 'all-yes' = 'all-yes',
  extra: Partial<LensRatingInput> = {},
): LensRatingInput {
  const full: CheckAnswer[] = answers === 'all-yes' ? ['yes', 'yes', 'yes', 'yes', 'yes'] : answers;
  return {
    lens,
    answers: full,
    reason: `Lens ${lens} holds.`,
    short: 'Leaves more to look after',
    evidence: [FILE_EVIDENCE],
    ...extra,
  };
}

export function allLenses(overrides: Record<number, Partial<LensRatingInput>> = {}) {
  return LENSES.map(({ number }) => lensRating(number, 'all-yes', overrides[number]));
}

export function oldOptionScore(
  overrides: Record<number, Partial<LensRatingInput>> = {},
): OptionScore {
  return summarize(
    Array.from({ length: 12 }, (_, index) =>
      buildLensScore(lensRating(index + 1, 'all-yes', overrides[index + 1]), 'yes'),
    ),
  );
}

export function option(
  key: string,
  overrides: Record<number, Partial<LensRatingInput>> = {},
  extra: Partial<OptionRatingInput> = {},
): OptionRatingInput {
  return { option_key: key, lenses: allLenses(overrides), ...extra };
}

export function scoreFile(...options: OptionRatingInput[]): ScoreFileInput {
  return { options };
}

export interface RetryAgents {
  improver?: string | null;
  rater?: string | null;
}

export function asAgent<T>(projectRoot: string, id: string | null | undefined, action: () => T): T {
  const before = process.env.SE_AGENT_ID;
  if (id === null || id === undefined) delete process.env.SE_AGENT_ID;
  else {
    process.env.SE_AGENT_ID = id;
    for (const kind of ['assessor', 'improver', 'adjudicator'] as const) {
      recordRatingAgentStart(projectRoot, { kind, agentId: id });
    }
  }
  try {
    return action();
  } finally {
    if (before === undefined) delete process.env.SE_AGENT_ID;
    else process.env.SE_AGENT_ID = before;
  }
}

export function improvementFor(
  projectRoot: string,
  id: string,
  file: ScoreFileInput,
  tag: string,
): { options: unknown[]; replaced: unknown[] } {
  const packet = readPendingContractPacket(projectRoot, id)!;
  const keys = new Set(file.options.map((entry) => entry.option_key));
  return {
    options: file.options.map((entry) => ({
      option_key: entry.option_key,
      label: `${entry.label ?? entry.option_key} ${tag}`.slice(0, 40),
      description: `Variant ${tag}`,
      changed: `Changed in ${tag}`,
    })),
    replaced: packet.options
      .filter((entry) => !keys.has(entry.option_key))
      .map((entry) => ({ option_key: entry.option_key, why: `Dropped in ${tag}` })),
  };
}

export function improveThenRate(
  projectRoot: string,
  id: string,
  file: ScoreFileInput,
  tag: string,
  agents: RetryAgents = {},
) {
  const improver = agents.improver === undefined ? 'improver-1' : agents.improver;
  const rater = agents.rater === undefined ? 'rater-1' : agents.rater;
  asAgent(projectRoot, improver, () =>
    improveDecision(projectRoot, id, improvementFor(projectRoot, id, file, tag)),
  );
  return asAgent(projectRoot, rater, () => scoreDecision(projectRoot, id, file));
}

export function rateFirst(
  projectRoot: string,
  id: string,
  file: ScoreFileInput,
  agent: string | null = 'first-rater',
) {
  return asAgent(projectRoot, agent, () => scoreDecision(projectRoot, id, file));
}
