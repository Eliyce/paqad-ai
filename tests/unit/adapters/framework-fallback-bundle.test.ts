import { describe, expect, it } from 'vitest';

import { buildFrameworkFallbackClause } from '@/adapters/shared/framework-fallback-clause.js';

describe('the entry-file fallback says checks are off (AC-22)', () => {
  it('AC-22 tells the agent to report Checks are off with the fix, and keeps the disabled case', () => {
    for (const name of ['paqad', 'Acme']) {
      const clause = buildFrameworkFallbackClause(name);
      expect(clause).toContain(`"Checks are off: ${name} missing"`);
      expect(clause).toContain('do not carry on quietly');
      expect(clause).toContain('`paqad-ai join`');
      expect(clause).toContain(
        `If ${name} is disabled, proceed as a normal assistant with no ${name} behavior.`,
      );
    }
  });
});
