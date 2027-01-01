import { spawn } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { build } from 'tsup';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { readPendingContractPacket, resolvePendingDecision } from '@/decisions/authoring.js';
import { recordRatingAgentStart } from '@/decisions/rating-agents.js';
import { markQuestionNotRated } from '@/decisions/scoring/score-check.js';
import { currentFeature, openFeatureChange } from '@/feature-evidence/stage-ledger.js';
import { specLineWriter } from '@/spec/answer-lines.js';
import { readChoiceRecord, writeChoiceRecord } from '@/spec/choice-record.js';
import { choicesBrief } from '@/spec/choice-search.js';
import { writeRequest } from '@/spec-pipeline/run-store.js';

import { asFinder, searchSpec } from '../../shared/choice-list.js';

const SES = 'ses_spec_lock';
const SOURCE = resolve(__dirname, '../../../src');
const HEADING = '## Functional requirements';
const EXPIRE = '- FR-1: A draft is deleted after 30 days.';
const SPEC = ['# Drafts', '', HEADING, '', EXPIRE, '', 'No choices: none.', ''].join('\n');
const HELD_MS = 600;

const ENTRY = `
import { createSpecChoicesCommand } from '@/cli/commands/spec-choices.js';
import { recoverAnswers } from '@/spec/answer-lines.js';

const [mode, root, file, startAt] = process.argv.slice(2);
Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.max(0, Number(startAt) - Date.now()));
if (mode === 'recover') recoverAnswers(root);
else createSpecChoicesCommand().parse([mode, file, '--project-root', root], { from: 'user' });
`;

const finding = (question: string) => ({
  spec_words: 'deleted after 30 days',
  question,
  options: [
    { label: 'Delete after 30 days', now: true },
    { label: 'Keep for ever', spec_edits: [{ heading: HEADING, before: EXPIRE, after: null }] },
  ],
});

describe('AC-53, AC-59: commands started at the same time take turns', () => {
  let work: string;
  let script: string;
  let root: string;
  let dir: string;

  beforeAll(async () => {
    work = realpathSync.native(mkdtempSync(join(tmpdir(), 'paqad-spec-lock-')));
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
      define: { __PKG_VERSION__: '"0.0.0"' },
      esbuildOptions(options) {
        options.alias = { '@': SOURCE };
      },
    });
    script = join(work, 'child.cjs');
  }, 60_000);
  afterAll(() => rmSync(work, { recursive: true, force: true }));

  beforeEach(() => {
    vi.stubEnv('SE_SESSION', SES);
    vi.stubEnv('SE_AGENT_ID', '');
    root = mkdtempSync(join(work, 'project-'));
    mkdirSync(join(root, '.paqad'), { recursive: true });
    openFeatureChange(root, SES, { adapter: 'claude-code', title: 'Drafts', ulidSeed: 5 });
    dir = currentFeature(root, SES)!;
    writeFileSync(join(root, 'spec.md'), SPEC);
    writeRequest(root, dir, 'Keep a list of drafts.');
  });
  afterEach(() => vi.unstubAllEnvs());

  function command(args: string[], agent = ''): Promise<string> {
    return new Promise((done) => {
      const env = { ...process.env, SE_SESSION: SES, SE_AGENT_ID: agent };
      const child = spawn('node', [script, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '';
      for (const stream of [child.stdout, child.stderr]) {
        stream.on('data', (chunk: Buffer) => void (out += chunk.toString()));
      }
      child.on('close', () => done(out));
    });
  }

  const pending = () => {
    try {
      return readdirSync(join(root, '.paqad/decisions/pending'));
    } catch {
      return [];
    }
  };
  const lock = () => join(root, '.paqad/tmp/answer-lines/.lock');

  async function whileHeld(args: string[], agent?: string): Promise<string> {
    mkdirSync(lock(), { recursive: true });
    const before = pending();
    const running = command([...args, '0'], agent);
    const first = await Promise.race([
      running,
      new Promise((done) => setTimeout(() => done('waiting'), HELD_MS)),
    ]);
    expect(first).toBe('waiting');
    expect(pending()).toEqual(before);
    rmdirSync(lock());
    return running;
  }

  function dueFinding(): void {
    const { questions } = searchSpec(root, SES, 'spec.md', {
      found: [finding('How long are drafts kept?'), finding('Who may delete a draft?')],
    });
    const waiting = readChoiceRecord(root, dir)!;
    markQuestionNotRated(root, questions[0]!, 'a test');
    const [keep] = readPendingContractPacket(root, questions[0]!)!.options;
    resolvePendingDecision(root, questions[0]!, keep!.option_key, '', {
      specLines: specLineWriter(root),
    });
    for (const name of pending()) rmSync(join(root, '.paqad/decisions/pending', name));
    writeChoiceRecord(root, dir, waiting);
  }

  function saveJson(body: object): string {
    const file = join(root, 'input.json');
    writeFileSync(file, JSON.stringify(body));
    return file;
  }

  it('opens a waiting finding once', async () => {
    for (let round = 0; round < 3; round += 1) {
      const startAt = String(Date.now() + 500);
      if (round > 0) {
        rmSync(join(root, '.paqad/decisions'), { recursive: true, force: true });
        rmSync(join(root, '.paqad/ledger/feature-evidence', dir, 'choices.json'));
        writeFileSync(join(root, 'spec.md'), SPEC);
      }
      dueFinding();
      const runs = Array.from({ length: 4 }, () => command(['recover', root, '-', startAt]));
      expect(await Promise.all(runs)).toEqual(['', '', '', '']);
      expect(pending()).toHaveLength(1);
      expect(pending()[0]).toBe(`${readChoiceRecord(root, dir)!.found[1]!.decision_id}.json`);
    }
  }, 30_000);

  it('releases a waiting finding only when no other command holds the lock', async () => {
    dueFinding();
    await whileHeld(['recover', root, '-']);
    expect(pending()).toHaveLength(1);
  });

  it('records a search only when no other command holds the lock', async () => {
    const payload = { session_id: SES };
    recordRatingAgentStart(root, { kind: 'choice-finder', agentId: 'finder-1', payload });
    asFinder(root, SES, () => choicesBrief(root, dir, 'spec.md'));
    const file = saveJson({ found: [finding('How long are drafts kept?')] });
    expect(await whileHeld(['record', root, file], 'finder-1')).toContain('"found": 1');
    expect(readChoiceRecord(root, dir)!.found).toHaveLength(1);
  });

  it('asks a question only when no other command holds the lock', async () => {
    searchSpec(root, SES, 'spec.md');
    const choice = '- CH-1: Drafts go. Source: none';
    writeFileSync(join(root, 'spec.md'), SPEC.replace('No choices: none.', choice));
    searchSpec(root, SES, 'spec.md');
    const question = finding('How long are drafts kept?');
    const file = saveJson({ ...question, spec_words: undefined, choice_id: 'CH-1' });
    expect(await whileHeld(['ask', root, file])).toContain('"asked"');
    expect(readFileSync(join(root, 'spec.md'), 'utf8')).toContain(choice);
    expect(pending()).toHaveLength(1);
  });
});
