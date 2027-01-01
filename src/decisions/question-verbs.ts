import { writeFeatureDecisionsIndex } from '@/feature-evidence/decisions-index.js';
import { activeChangeKey, resolveActiveChange } from '@/feature-evidence/stage-ledger.js';
import { DECISION_CATEGORIES } from '@/planning/decision-packet.js';
import { recoverAnswers, specLineWriter } from '@/spec/answer-lines.js';

import {
  addWriteInOption,
  answerPendingDecision,
  assertAlwaysAllowed,
  assertMayAnswer,
  createPendingDecision,
  type ContractDecisionOption,
} from './authoring.js';
import { formatCreateOutput, printDecisionOutput, shellArg } from './earlier-answers.js';
import { assertNotChoiceFinder } from './rating-agents.js';
import type { StandingAnswer } from './standing-answers.js';

function editDistance(a: string, b: string): number {
  const rows = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = 0; i <= a.length; i++) rows[i][0] = i;
  for (let j = 0; j <= b.length; j++) rows[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      rows[i][j] = Math.min(rows[i - 1][j] + 1, rows[i][j - 1] + 1, rows[i - 1][j - 1] + cost);
    }
  }
  return rows[a.length][b.length];
}

function nearestCategory(input: string): string {
  let best: string = DECISION_CATEGORIES[0];
  let bestDist = Infinity;
  for (const category of DECISION_CATEGORIES) {
    const dist = editDistance(input, category);
    if (dist < bestDist) {
      bestDist = dist;
      best = category;
    }
  }
  return best;
}

export interface OpenQuestionInput {
  category: string;
  title: string;
  context: string;
  option?: ContractDecisionOption[];
  recommendation?: string | null;
  workstream?: string;
  session?: string;
  askAnyway?: boolean;
}

function indexDecisions(projectRoot: string, session: string | undefined): void {
  const active = resolveActiveChange(projectRoot, session);
  if (!active) return;
  writeFeatureDecisionsIndex(projectRoot, active.dirName, { sessionId: active.sessionId });
}

export function openQuestion(projectRoot: string, input: OpenQuestionInput): string {
  recoverAnswers(projectRoot);
  if (!(DECISION_CATEGORIES as readonly string[]).includes(input.category)) {
    throw new Error(
      `Unknown category "${input.category}". Did you mean "${nearestCategory(input.category)}"? ` +
        `Valid categories: ${DECISION_CATEGORIES.join(', ')}.`,
    );
  }
  const result = createPendingDecision(projectRoot, {
    category: input.category,
    title: input.title,
    context: input.context,
    options: input.option ?? [],
    recommendation: input.recommendation ?? null,
    change: activeChangeKey(projectRoot, input.session),
    workstream: input.workstream ?? (process.env.SE_WORKSTREAM?.trim() || null),
    askAnyway: input.askAnyway === true,
    agentWorded: true,
    scored: true,
  });
  if (result.reused) indexDecisions(projectRoot, input.session);
  return printDecisionOutput(formatCreateOutput(projectRoot, result));
}

export interface AnswerQuestionInput {
  rationale?: string;
  early?: string;
  other?: string;
  always?: boolean;
  session?: string;
}

export function answerQuestion(
  projectRoot: string,
  id: string,
  chosen: string,
  input: AnswerQuestionInput = {},
): { path: string; chosen: string; rule?: StandingAnswer } {
  recoverAnswers(projectRoot);
  assertNotChoiceFinder(projectRoot, 'answer a question');
  if (input.always) assertAlwaysAllowed(projectRoot, id, input.other);
  assertMayAnswer(projectRoot, id, chosen, {
    early: input.early,
    ...(input.other
      ? { command: `paqad-ai decision resolve ${id} other --other ${shellArg(input.other)}` }
      : {}),
  });
  const key = input.other ? addWriteInOption(projectRoot, id, input.other) : chosen;
  const active = resolveActiveChange(projectRoot, input.session);
  const { path, rule } = answerPendingDecision(projectRoot, id, key, input.rationale ?? '', {
    change: active ? active.key : null,
    always: input.always === true,
    early: input.early,
    specLines: specLineWriter(projectRoot),
  });
  indexDecisions(projectRoot, input.session);
  return { path, chosen: key, ...(rule ? { rule } : {}) };
}
