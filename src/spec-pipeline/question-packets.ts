import { createHash } from 'node:crypto';

import {
  createPendingDecision,
  readContractDecisions,
  type ContractDecisionOption,
  type ContractDecisionOrigin,
} from '@/decisions/authoring.js';
import { featureChangeKey } from '@/feature-evidence/paths.js';

import type { PipelineQuestion } from './types.js';

const CATEGORY = 'intake.requirement';
const MIN_OPTIONS = 2;
const MAX_OPTIONS = 5;

export interface MintedQuestion {
  id: string;
  question: string;
  reused: boolean;
}

function normalize(text: string): string {
  return text.trim().toLowerCase().replace(/\s+/g, ' ');
}

export function questionToken(question: PipelineQuestion): string {
  const body = `${normalize(question.business_text)}::${question.options.map(normalize).sort().join('|')}`;
  return `[spec-question:${createHash('sha256').update(body).digest('hex').slice(0, 16)}]`;
}

function optionKey(label: string, used: Set<string>): string {
  const base =
    normalize(label)
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'option';
  let key = base;
  let suffix = 2;
  while (used.has(key)) key = `${base}-${suffix++}`;
  used.add(key);
  return key;
}

function optionsFor(question: PipelineQuestion): ContractDecisionOption[] {
  const used = new Set<string>();
  return question.options.slice(0, MAX_OPTIONS).map((label) => ({
    option_key: optionKey(label, used),
    label,
  }));
}

export function mintQuestionPackets(
  projectRoot: string,
  questions: readonly PipelineQuestion[],
  dirName: string,
  origin: ContractDecisionOrigin = 'spec-question',
): MintedQuestion[] {
  const change = featureChangeKey(dirName);
  const known = new Set(
    readContractDecisions(projectRoot)
      .filter(({ packet }) => packet.change === change)
      .map(({ packet }) => /\[spec-question:[0-9a-f]{16}\]/.exec(packet.context)?.[0])
      .filter((token): token is string => token !== undefined),
  );
  const minted: MintedQuestion[] = [];
  for (const question of questions) {
    if (!Array.isArray(question.options) || question.options.length < MIN_OPTIONS) continue;
    const token = questionToken(question);
    if (known.has(token)) continue;
    known.add(token);
    const result = createPendingDecision(projectRoot, {
      category: CATEGORY,
      title: question.business_text,
      context: `${question.why_it_matters}\n\n${token}`,
      options: optionsFor(question),
      origin,
      change,
      scored: true,
    });
    minted.push({
      id: result.id,
      question: question.business_text,
      reused: result.reused !== undefined,
    });
  }
  return minted;
}
