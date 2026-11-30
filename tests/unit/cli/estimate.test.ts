import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createEstimateCommand, renderEstimateText } from '@/cli/commands/estimate.js';
import { createProgram } from '@/cli/program.js';

import { writePastBundles } from '../cost/estimate.fixture.js';

describe('paqad-ai estimate (EST-6)', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'paqad-cli-estimate-'));
    execFileSync('git', ['init', '-q'], { cwd: root });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    process.exitCode = undefined;
    rmSync(root, { recursive: true, force: true });
  });

  async function estimate(...args: string[]): Promise<string> {
    let out = '';
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
      out += String(chunk);
      return true;
    });
    await createEstimateCommand({ clock: () => 0 }).parseAsync([...args, '--project-root', root], {
      from: 'user',
    });
    vi.restoreAllMocks();
    return out;
  }

  it('is registered on the program', () => {
    expect(createProgram().commands.map((command) => command.name())).toContain('estimate');
  });

  it('AC-49: in a fresh project --json prints the defaults estimate, creates nothing and exits 0', async () => {
    const out = await estimate('add a csv export', '--json');
    const result = JSON.parse(out) as Record<string, unknown> & {
      basis: { kind: string; line: string };
      line: string;
      stages: unknown[];
    };
    expect(process.exitCode ?? 0).toBe(0);
    expect(result.description).toBe('add a csv export');
    expect(result.lane).toBe('full');
    expect(result.basis.kind).toBe('defaults');
    expect(result.basis.line).toBe("based on paqad's defaults; no history here yet");
    expect(result.line).toContain("based on paqad's defaults; no history here yet");
    expect(result.stages).toHaveLength(6);
    expect(existsSync(join(root, '.paqad'))).toBe(false);
    expect(readdirSync(join(root, '.git', 'refs'))).not.toContain('paqad');
  });

  it('AC-49: the plain-words output names the basis and every stage', async () => {
    const out = await estimate('add a csv export');
    expect(out.split('\n').slice(0, 2)).toMatchInlineSnapshot(`
      [
        "For: add a csv export",
        "Estimate: about 1 to 4 h · 7.6M to 28.7M tokens · $11 to $42 · based on paqad's defaults; no history here yet",
      ]
    `);
    expect(out).toContain('development: about');
    expect(out).toContain('never blocks or pauses the lane');
  });

  it('EST-6: --lane picks the lane and history drives the basis line', async () => {
    writePastBundles(root, 5);
    const full = JSON.parse(await estimate('x', '--json')) as { basis: { line: string } };
    expect(full.basis.line).toBe('based on 5 past full-lane changes in this project');
    const fast = JSON.parse(await estimate('x', '--json', '--lane', 'fast')) as {
      lane: string;
      stages: unknown[];
    };
    expect(fast.lane).toBe('fast');
    expect(fast.stages).toHaveLength(3);
    const before = readdirSync(join(root, '.paqad/ledger/feature-evidence')).sort();
    await estimate('x');
    expect(readdirSync(join(root, '.paqad/ledger/feature-evidence')).sort()).toEqual(before);
  });

  it('renders text without a description line when none is given', () => {
    const text = renderEstimateText({
      description: '',
      lane: 'full',
      basis: { kind: 'defaults', reason: 'no-history', count: 0, line: 'based on x' },
      stages: [],
      total: {
        low: { wall_ms: 3_600_000, tokens: 1, usd: 1 },
        high: { wall_ms: 7_200_000, tokens: 2, usd: 2 },
      },
      currency: 'USD',
      price_table: '2026-10-19',
      line: '',
    });
    expect(text.startsWith('Estimate: about 1 to 2 h')).toBe(true);
  });
});
