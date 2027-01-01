import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createDecisionCommand } from '@/cli/commands/decision.js';
import { createSpecCommand } from '@/cli/commands/spec.js';
import { createPendingDecision, readPendingContractPacket } from '@/decisions/authoring.js';
import { recordRatingAgentStart } from '@/decisions/rating-agents.js';

describe('a choice finder run', () => {
  let root: string;
  let id: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'paqad-finder-refused-'));
    mkdirSync(join(root, '.paqad'), { recursive: true });
    writeFileSync(join(root, 'input.json'), '{}');
    vi.stubEnv('SE_SESSION', 'ses_finder');
    id = createPendingDecision(root, {
      category: 'architecture-path',
      title: 'Where are drafts kept?',
      context: 'Drafts need a home.',
      options: [
        { option_key: 'db', label: 'Database' },
        { option_key: 'file', label: 'File' },
      ],
    }).id;
    recordRatingAgentStart(root, {
      kind: 'choice-finder',
      agentId: 'finder-1',
      payload: { session_id: 'ses_finder' },
    });
    vi.stubEnv('SE_AGENT_ID', 'finder-1');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    process.exitCode = undefined;
    rmSync(root, { recursive: true, force: true });
  });

  it.each([
    ['resolve', 'db'],
    ['score', 'input.json'],
    ['improve', 'input.json'],
    ['adjudicate', 'input.json'],
    ['auto'],
    ['overrule', 'db', 'why'],
  ])('AC-42: cannot run decision %s', async (verb, ...rest) => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const args = rest.map((arg) => (arg.endsWith('.json') ? join(root, arg) : arg));
    await createDecisionCommand().parseAsync([verb, id, ...args, '--project-root', root], {
      from: 'user',
    });
    expect(process.exitCode).toBe(1);
    expect(errors.mock.calls.flat().join('\n')).toContain('The choice finder cannot');
    expect(readPendingContractPacket(root, id)?.status).toBe('pending');
  });

  it('AC-42: cannot freeze the spec', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    await createSpecCommand().parseAsync(['freeze', 'spec.md', '--project-root', root], {
      from: 'user',
    });
    expect(process.exitCode).toBe(1);
    expect(errors.mock.calls.flat().join('\n')).toContain('cannot freeze the spec');
  });
});
