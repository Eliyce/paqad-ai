import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { PATHS } from '@/core/constants/paths.js';
import { activeChangeKey } from '@/feature-evidence/stage-ledger.js';

import {
  assertContractDecisionId,
  mintDecisionId,
  writeResolvedContractPacket,
  type ResolvedContractDecision,
} from './authoring.js';
import { isAiAnswer, reviewStateOf, type AnswerProbe } from './decided-by.js';
import { saveWithSpecLines, type SpecLineWriter } from './spec-line-writer.js';
import { assertNotStageAgent } from './standing-answers.js';

export interface OverruleResult {
  id: string;
  path: string;
  overrules: string;
  chosen: string;
}

function readResolved(projectRoot: string, id: string): ResolvedContractDecision | null {
  const path = join(projectRoot, PATHS.DECISIONS_RESOLVED_DIR, `${id}.json`);
  if (!existsSync(path)) return null;
  return JSON.parse(readFileSync(path, 'utf8')) as ResolvedContractDecision;
}

export function overruledBy(projectRoot: string, id: string): string | null {
  const dir = join(projectRoot, PATHS.DECISIONS_RESOLVED_DIR);
  if (!existsSync(dir)) return null;
  for (const name of readdirSync(dir).filter((entry) => entry.endsWith('.json'))) {
    try {
      const packet = JSON.parse(readFileSync(join(dir, name), 'utf8')) as {
        id?: string;
        overrules?: string;
      };
      if (packet.overrules === id && typeof packet.id === 'string') return packet.id;
    } catch {}
  }
  return null;
}

export function overruleDecision(
  projectRoot: string,
  id: string,
  optionKey: string,
  rationale: string,
  session?: string,
  specLines?: SpecLineWriter,
): OverruleResult {
  assertNotStageAgent('overrule an AI answer');
  assertContractDecisionId(id);
  const old = readResolved(projectRoot, id);
  if (old === null)
    throw new Error(`Decision ${id} is not answered, so there is nothing to overrule.`);
  if (!isAiAnswer(old as never)) {
    throw new Error(`Decision ${id} was answered by a person. Only an AI answer is overruled.`);
  }
  if (!old.options.some((option) => option.option_key === optionKey)) {
    const keys = old.options.map((option) => option.option_key).join(', ');
    throw new Error(`Option "${optionKey}" is not one of ${id}'s options (${keys}).`);
  }
  if (optionKey === old.chosen) {
    throw new Error(`${optionKey} is the answer the AI gave. Pick another option to overrule it.`);
  }
  const earlier = overruledBy(projectRoot, id);
  if (earlier !== null) throw new Error(`${id} was already overruled by ${earlier}.`);

  const change = old.change ?? activeChangeKey(projectRoot, session) ?? undefined;
  const next: ResolvedContractDecision = {
    id: mintDecisionId(),
    category: old.category,
    title: old.title,
    context: old.context,
    options: old.options.map((option) => ({
      option_key: option.option_key,
      label: option.label,
      ...(option.spec_edits !== undefined ? { spec_edits: option.spec_edits } : {}),
    })),
    recommendation: null,
    created_at: new Date().toISOString(),
    status: 'resolved',
    ...(change ? { change } : {}),
    ...(old.origin ? { origin: old.origin } : {}),
    chosen: optionKey,
    rationale: rationale.trim() === '' ? `Overrules ${id}.` : rationale.trim(),
    resolved_at: new Date().toISOString(),
    decided_by: { kind: 'human' },
    overrules: id,
  };
  const path = saveWithSpecLines(
    specLines,
    { packet: next, chosen: optionKey, overrules: { packet: old, chosen: old.chosen } },
    () => writeResolvedContractPacket(projectRoot, next),
  );
  return { id: next.id, path, overrules: id, chosen: optionKey };
}

export function reviewOf(projectRoot: string, packet: AnswerProbe & { id?: string }) {
  const state = reviewStateOf(packet);
  if (state === null || typeof packet.id !== 'string') return state;
  return overruledBy(projectRoot, packet.id) !== null ? ('overruled' as const) : state;
}
