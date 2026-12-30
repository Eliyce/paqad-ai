import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { build } from 'tsup';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createPendingDecision, readPendingContractPacket } from '@/decisions/authoring.js';

import { improvementFor, option, rateFirst, scoreFile } from './fixtures.js';

const WEAK = {
  5: { answers: ['no', 'no', 'yes', 'yes', 'yes'] as const, short: 'Adds a model call' },
};
const SOURCE = resolve(__dirname, '../../../../src');

const ENTRY = `
import { readFileSync } from 'node:fs';
import { improveDecision } from '@/decisions/scoring/improve.js';
import { adjudicate } from '@/decisions/scoring/adjudicate.js';
import { withPacketLock } from '@/decisions/scoring/packet-lock.js';

const [mode, root, id, file, agent] = process.argv.slice(2);
process.env.SE_AGENT_ID = agent;
try {
  if (mode === 'improve') {
    improveDecision(root, id, JSON.parse(readFileSync(file, 'utf8')), { agentId: agent });
  } else if (mode === 'adjudicate') {
    adjudicate(root, id, { adjudicator: { agent: 'paqad-adjudicator' }, flips: [] }, { agentId: agent });
  } else {
    withPacketLock(root, id, () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 900));
  }
  process.stdout.write('ok');
} catch (error) {
  process.stdout.write('refused: ' + error.message);
}
`;

function run(script: string, args: string[]): Promise<{ out: string; ms: number }> {
  const started = Date.now();
  return new Promise((done) => {
    const child = spawn('node', [script, ...args], { stdio: ['ignore', 'pipe', 'inherit'] });
    let out = '';
    child.stdout.on('data', (chunk: Buffer) => {
      out += chunk.toString();
    });
    child.on('close', () => done({ out, ms: Date.now() - started }));
  });
}

describe('FR-91 two writers on one packet do not lose an improvement', () => {
  let work: string;
  let root: string;
  let script: string;

  beforeAll(async () => {
    work = realpathSync.native(mkdtempSync(join(tmpdir(), 'paqad-writers-')));
    root = join(work, 'project');
    mkdirSync(join(root, '.paqad/configs'), { recursive: true });
    writeFileSync(join(root, 'package.json'), '{\n  "name": "x"\n}\n');
    const entry = join(work, 'child.ts');
    writeFileSync(entry, ENTRY);
    await build({
      entry: { child: entry.replace(/\\/g, '/') },
      outDir: work,
      format: ['cjs'],
      platform: 'node',
      config: false,
      dts: false,
      silent: true,
      clean: false,
      noExternal: [/.*/],
      esbuildOptions(options) {
        options.alias = { '@': SOURCE };
      },
    });
    script = join(work, 'child.cjs');
  });

  afterAll(() => {
    rmSync(work, { recursive: true, force: true });
  });

  function open(title: string): string {
    const id = createPendingDecision(root, {
      category: 'architecture-path',
      title,
      context: 'Pick where review results are kept.',
      options: [
        { option_key: 'inline', label: 'In the review file' },
        { option_key: 'ledger', label: 'In the ledger' },
      ],
      change: 'change-writers',
      scored: true,
    }).id;
    rateFirst(root, id, scoreFile(option('inline', WEAK as never), option('ledger')));
    return id;
  }

  it('lets only one of two simultaneous improvers save, and keeps the saved one whole', async () => {
    const id = open('Where do results live writers a?');
    const files = ['one', 'two'].map((tag) => {
      const path = join(work, `${tag}.json`);
      writeFileSync(
        path,
        JSON.stringify(
          improvementFor(
            root,
            id,
            scoreFile(option('inline', WEAK as never), option('ledger')),
            tag,
          ),
        ),
      );
      return path;
    });
    const results = await Promise.all([
      run(script, ['improve', root, id, files[0], 'improver-1']),
      run(script, ['improve', root, id, files[1], 'improver-2']),
    ]);
    const saved = results.filter((entry) => entry.out === 'ok');
    expect(saved).toHaveLength(1);
    expect(results.find((entry) => entry.out !== 'ok')!.out).toMatch(/already waiting/);
    const packet = readPendingContractPacket(root, id)!;
    expect(packet.improvement).toMatchObject({ status: 'waiting' });
    const winner = results[0].out === 'ok' ? 'improver-1' : 'improver-2';
    expect(packet.improvement?.agent).toBe(winner);
    expect(packet.retries!.count).toBe(0);
    const tag = winner === 'improver-1' ? 'one' : 'two';
    for (const entry of packet.improvement?.options ?? []) {
      expect(entry.label.endsWith(tag)).toBe(true);
    }
  });

  it('makes the Adjudicator wait while another writer holds the packet', async () => {
    const id = open('Where do results live writers b?');
    const holder = run(script, ['hold', root, id, '-', 'holder']);
    await new Promise((wait) => setTimeout(wait, 250));
    const waited = await run(script, ['adjudicate', root, id, '-', 'judge']);
    await holder;
    expect(waited.out).toBe('ok');
    expect(waited.ms).toBeGreaterThan(500);
    expect(readPendingContractPacket(root, id)!.adjudication?.status).toBe('done');
  });
});
