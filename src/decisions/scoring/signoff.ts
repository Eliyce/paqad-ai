import { mintDecisionId, writeResolvedContractPacket } from '@/decisions/authoring.js';
import { AI_RESPONDER } from '@/decisions/decided-by.js';

import { LENS_VERSION } from './lenses.js';

export const AI_SIGNER = 'Adjudicator (AI)';
export const SIGNOFF_AGENT = 'paqad-adjudicator';
export const SIGNOFF_TITLE = 'Sign off the frozen spec';

export interface SignoffInvariant {
  invariant_id: string;
  statement: string;
}

export interface AiSignoffInput {
  change: string;
  specId: string;
  invariants: readonly SignoffInvariant[];
  choices?: readonly string[];
  model?: string;
  now?: () => Date;
}

export function writeAiSignoff(
  projectRoot: string,
  input: AiSignoffInput,
): { id: string; path: string } {
  const at = (input.now ?? (() => new Date()))().toISOString();
  const listed =
    input.invariants.length === 0
      ? ['- The spec lists no invariants.']
      : input.invariants.map((entry) => `- ${entry.invariant_id}: ${entry.statement}`);
  const id = mintDecisionId();
  const path = writeResolvedContractPacket(projectRoot, {
    id,
    category: 'spec.change',
    title: SIGNOFF_TITLE,
    context: [
      `Spec ${input.specId} was frozen with auto decisions on, so it is signed as ${AI_SIGNER}, never in a person's name.`,
      `Invariants signed (${input.invariants.length}):`,
      ...listed,
      ...(input.choices?.length
        ? [
            "Choices in the spec, with request quotes and search results kept in this change's local record:",
            ...input.choices.map((line) => `- ${line}`),
          ]
        : []),
    ].join('\n'),
    options: [
      { option_key: 'sign', label: `Sign as ${AI_SIGNER}` },
      { option_key: 'hold', label: 'Hold the freeze for a person' },
    ],
    recommendation: 'sign',
    created_at: at,
    status: 'resolved',
    change: input.change,
    fixed: true,
    chosen: 'sign',
    rationale: `Signed as ${AI_SIGNER} with ${input.invariants.length} invariants listed in this file.`,
    resolved_at: at,
    responded_by: AI_RESPONDER,
    decided_by: {
      kind: 'ai',
      agent: SIGNOFF_AGENT,
      ...(input.model ? { model: input.model } : {}),
      lens_version: LENS_VERSION,
    },
    review: 'not reviewed',
    invariants: input.invariants.map((entry) => ({
      invariant_id: entry.invariant_id,
      statement: entry.statement,
    })),
  } as Parameters<typeof writeResolvedContractPacket>[1]);
  return { id, path };
}
