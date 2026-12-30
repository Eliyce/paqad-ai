import { describe, expect, it } from 'vitest';

import { SENSITIVE_PATH_PATTERNS, isSensitivePath } from '@/planning/slicing.js';

describe('AC-19 sensitive paths cover payments, billing, migrations, roles and permissions', () => {
  it.each([
    'src/payments/charge.ts',
    'src/stripe-payment.ts',
    'src/billing/invoice.ts',
    'src/billing-cycle.ts',
    'db/migrations/001-init.sql',
    'src/data-migration.ts',
    'src/roles/admin.ts',
    'src/user-roles.ts',
    'src/permissions/check.ts',
    'src/permission-map.ts',
  ])('treats %s as sensitive', (file) => {
    expect(isSensitivePath(file)).toBe(true);
  });

  it.each([
    'src/payload.ts',
    'src/paymate.ts',
    'src/bill.ts',
    'src/migrate-docs.ts',
    'src/controllers/index.ts',
    'src/rolling-window.ts',
    'src/permit.ts',
    'docs/readme.md',
  ])('leaves %s as an ordinary path', (file) => {
    expect(isSensitivePath(file)).toBe(false);
  });

  it('keeps the older patterns', () => {
    for (const file of ['src/auth/login.ts', 'src/secrets/key.ts', 'runtime/hooks/gate.mjs']) {
      expect(isSensitivePath(file)).toBe(true);
    }
    expect(SENSITIVE_PATH_PATTERNS.length).toBeGreaterThan(10);
  });
});
