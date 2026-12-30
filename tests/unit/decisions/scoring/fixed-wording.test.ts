import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

describe('AC-5 the fixed slice question names no build time trade-off', () => {
  it('says the slice gate runs again, not more build time', () => {
    const source = readFileSync(join(process.cwd(), 'src/cli/commands/stage-slice.ts'), 'utf8');
    expect(source).not.toMatch(/more build time/i);
    expect(source).toContain("trade_off: 'the slice gate runs again on the same files'");
  });
});
