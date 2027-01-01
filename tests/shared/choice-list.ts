import type { ChoiceFacts } from '@/spec/choice-blockers.js';

export const NO_CHOICES_LINE = 'No choices: the request settles everything.';

export function choiceFacts(overrides: Partial<ChoiceFacts> = {}): ChoiceFacts {
  return {
    request: 'Show a greeting. Keep "small" files.',
    request_missing: 'Save the request first.',
    decisions: {},
    rules: new Set(),
    ...overrides,
  };
}
