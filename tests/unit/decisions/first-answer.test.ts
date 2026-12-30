import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  createPendingDecision,
  readPendingContractPacket,
  resolvePendingDecision,
} from '@/decisions/authoring.js';

describe('AC-24 the first recorded answer wins and an empty answer waits', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'paqad-first-answer-'));
  });

  afterEach(() => rmSync(root, { recursive: true, force: true }));

  function open(): string {
    return createPendingDecision(root, {
      category: 'architecture-path',
      title: 'Where should review results live?',
      context: 'c',
      options: [
        { option_key: 'inline', label: 'In the review file' },
        { option_key: 'ledger', label: 'In the ledger' },
      ],
    }).id;
  }

  it('refuses a later answer and keeps the first', () => {
    const id = open();
    resolvePendingDecision(root, id, 'inline', 'first');
    expect(() => resolvePendingDecision(root, id, 'ledger', 'second')).toThrow(
      /first recorded answer stands/,
    );
  });

  it('leaves the packet waiting on an empty answer', () => {
    const id = open();
    expect(() => resolvePendingDecision(root, id, '')).toThrow(/stays waiting/);
    expect(() => resolvePendingDecision(root, id, '   ')).toThrow(/stays waiting/);
    expect(readPendingContractPacket(root, id)?.status).toBe('pending');
    expect(resolvePendingDecision(root, id, 'ledger').packet.chosen).toBe('ledger');
  });
});
