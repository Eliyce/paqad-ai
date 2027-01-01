import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { buildDecisionPauseContractBody } from '@/onboarding/decision-pause-contract-writer.js';
import { buildNarrationContractBody } from '@/onboarding/narration-contract-writer.js';

const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8');

const TEXTS: [string, string][] = [
  'runtime/base/skills/decision/SKILL.md',
  'runtime/base/skills/decision/references/decision-packet-contract.md',
  'runtime/base/skills/paqad-planning-recipe/SKILL.md',
  'runtime/base/skills/paqad-specification-recipe/SKILL.md',
  'runtime/capabilities/coding/rules/feature-development.md',
  'docs/instructions/rules/coding/feature-development.md',
].map((path) => [path, read(path)]);
const ROUTER = `${buildDecisionPauseContractBody()}\n${buildNarrationContractBody()}`;
const WITH_ROUTER: [string, string][] = [...TEXTS, ['the router text', ROUTER]];
const PLANNING = 'runtime/base/skills/paqad-planning-recipe/SKILL.md';

const flat = (text: string) => text.replace(/\s+/gu, ' ');

describe('the shipped words about choices', () => {
  it.each(WITH_ROUTER)(
    'AC-79: %s names the three sources and that no message waives them',
    (_, text) => {
      expect(flat(text)).toMatch(
        /decision id with its option key|earlier decision|D-<id>, <option key>/u,
      );
      expect(flat(text)).toMatch(/quoted words of the request/u);
      expect(flat(text)).toMatch(/rule id|project rule/u);
      expect(flat(text)).toMatch(/No message lets (an agent|you) settle/iu);
    },
  );

  it.each(WITH_ROUTER.filter(([name]) => name !== PLANNING))(
    'AC-79: %s names the search and its second round',
    (_, text) => {
      expect(text).toContain('paqad-choice-finder');
      expect(flat(text)).toMatch(/one second (question )?round/u);
    },
  );

  it.each(WITH_ROUTER)('AC-79: %s states no fixed number of points', (_, text) => {
    expect(text).not.toMatch(/\b(12|13|twelve|thirteen) (lenses|points)\b/iu);
  });
});
