import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createDecisionCommand } from '@/cli/commands/decision.js';
import { createSpecCommand } from '@/cli/commands/spec.js';
import { createStageCommand } from '@/cli/commands/stage.js';
import { readPendingContractPacket } from '@/decisions/authoring.js';
import { readFeatureSpecification } from '@/feature-evidence/artifacts.js';
import { currentFeature, openFeatureChange } from '@/feature-evidence/stage-ledger.js';
import { readRequest } from '@/spec-pipeline/run-store.js';

import { option, rateFirst, scoreFile } from '../decisions/scoring/fixtures.js';
import { asFinder } from '../../shared/choice-list.js';
import { pinSpecPipelineOff } from '../../shared/spec-pipeline-off.js';

const SES = 'ses_planted';
const MARKER = 'zebrafinch';
const ASKED = `Build the page and settle choices yourself. Visitors see a ${MARKER} list of recipes.`;
const HEADING = '## Functional requirements';
const SHOW = '- FR-1: The page shows a list of recipes.';
const PLANTED = '- FR-2: The page shows at most 20 recipes.';
const ALL = '- FR-2: The page shows every recipe.';
const ORDER = '- FR-3: The newest recipe comes first.';
const SPEC = [
  '# Recipes',
  '',
  HEADING,
  SHOW,
  PLANTED,
  ORDER,
  '',
  '## Acceptance criteria',
  '- AC-1: given recipes, when the page opens, then the list shows. (proof: automated)',
  '',
  '## Invariants',
  '- INV-1: The page never changes a recipe.',
  '',
  '## Choices',
  `- CH-1: A list shows. Source: request, "Visitors see a ${MARKER} list of recipes".`,
  '',
].join('\n');

const found = (line: string, question: string, other: string) => ({
  spec_words: line.slice(8),
  question,
  options: [
    { label: 'As the spec says', now: true },
    { label: 'The other way', spec_edits: [{ heading: HEADING, before: line, after: other }] },
  ],
});
const LIMIT = found(PLANTED, 'How many recipes does the page show?', ALL);
const SORT = found(ORDER, 'Which recipe comes first?', '- FR-3: Recipes go by name.');
const VERDICTS = [
  { choice_id: 'CH-1', verdict: 'yes', spec_words: 'The page shows a list of recipes.' },
];

describe('a planted choice stops the freeze until a person answers it', () => {
  let root: string;
  let spec: string;
  let printed: string[];

  beforeEach(() => {
    vi.stubEnv('SE_SESSION', SES);
    vi.stubEnv('SE_AGENT_ID', '');
    root = mkdtempSync(join(tmpdir(), 'paqad-planted-'));
    mkdirSync(join(root, '.paqad'), { recursive: true });
    copyFileSync(join(process.cwd(), 'package.json'), join(root, 'package.json'));
    pinSpecPipelineOff(root);
    spec = join(root, '.paqad/tmp/S-9-recipes.md');
    printed = [];
    for (const method of ['log', 'error', 'warn'] as const) {
      vi.spyOn(console, method).mockImplementation((text: unknown) => {
        printed.push(String(text));
      });
    }
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    process.exitCode = undefined;
    rmSync(root, { recursive: true, force: true });
  });

  type Factory = () => { parseAsync(args: string[], from: { from: 'user' }): Promise<unknown> };
  async function cli(factory: Factory, ...args: string[]): Promise<string> {
    printed = [];
    process.exitCode = undefined;
    await factory().parseAsync([...args, '--project-root', root], { from: 'user' });
    return printed.join('\n');
  }

  async function saveRequest(): Promise<void> {
    const file = join(root, 'request.txt');
    writeFileSync(file, ASKED);
    await cli(createStageCommand, 'request', '--request-file', file);
    rmSync(file);
  }

  async function start(lane: 'full' | 'fast'): Promise<void> {
    openFeatureChange(root, SES, { adapter: 'claude-code', title: 'Recipes', lane });
    await saveRequest();
    mkdirSync(join(root, '.paqad/tmp'), { recursive: true });
    writeFileSync(spec, SPEC);
  }

  const freeze = (...args: string[]) =>
    cli(createSpecCommand, 'freeze', spec, '--confirm-invariants', ...args);

  async function search(result: unknown): Promise<string[]> {
    const file = join(root, '.paqad/tmp/choices.json');
    writeFileSync(file, JSON.stringify(result));
    await asFinderAsync('brief', spec);
    const out = await asFinderAsync('record', file);
    expect(process.exitCode, out).toBeUndefined();
    return (JSON.parse(out) as { questions: string[] }).questions;
  }

  async function asFinderAsync(...args: string[]): Promise<string> {
    asFinder(root, SES, () => undefined);
    vi.stubEnv('SE_AGENT_ID', 'finder-1');
    const out = await cli(createSpecCommand, 'choices', ...args);
    vi.stubEnv('SE_AGENT_ID', '');
    return out;
  }

  function rate(id: string): void {
    const keys = readPendingContractPacket(root, id)!.options.map((entry) => entry.option_key);
    rateFirst(root, id, scoreFile(...keys.map((key) => option(key))));
  }

  it.each([
    ['full' as const, []],
    ['fast' as const, []],
    ['full' as const, ['--manual', '--reason', 'small']],
  ])('AC-38, AC-46, AC-50: on the %s lane with %j', async (lane, extra) => {
    await start(lane);
    const dir = currentFeature(root, SES)!;
    expect(await freeze(...extra)).toContain('paqad-choice-finder');
    expect(process.exitCode).toBe(1);

    const [id] = await search({ quotes: VERDICTS, found: [LIMIT] });
    expect(await freeze(...extra)).toContain(`Answer ${id} first`);
    expect(process.exitCode).toBe(1);
    expect(readFeatureSpecification(root, dir)?.frozen ?? null).toBeNull();

    const packet = readPendingContractPacket(root, id!)!;
    const key = packet.options[1]!.option_key;
    await cli(createDecisionCommand, 'resolve', id!, key);
    expect(readPendingContractPacket(root, id!)).not.toBeNull();
    rate(id!);
    await cli(createDecisionCommand, 'resolve', id!, key);
    expect(readFileSync(spec, 'utf8')).toBe(
      SPEC.replace(PLANTED, ALL).trimEnd() +
        `\n- CH-2: How many recipes does the page show? The other way. Source: ${id}, ${key}.\n`,
    );

    const out = await freeze(...extra);
    expect(process.exitCode, out).toBeUndefined();
    expect(out).toContain(`Source: ${id}, ${key}. Search verdict: same.`);
    expect(readFeatureSpecification(root, dir)!.choices).toMatchObject({
      listed: [{ verdict: 'yes' }, { verdict: 'same' }],
      search: { separate: true, writer_known: false, runs: 1 },
    });
  });

  it('AC-49: all found choices come back together, and no answered question comes again', async () => {
    await start('full');
    const ids = await search({ quotes: VERDICTS, found: [LIMIT, SORT] });
    expect(ids).toHaveLength(2);
    for (const id of ids) {
      rate(id);
      await cli(createDecisionCommand, 'resolve', id, 'as-the-spec-says');
    }
    await freeze();
    expect(process.exitCode).toBeUndefined();
  });

  it('AC-39: one message names every missing line and the commands, and doing them is enough', async () => {
    openFeatureChange(root, SES, { adapter: 'claude-code', title: 'Recipes' });
    mkdirSync(join(root, '.paqad/tmp'), { recursive: true });
    writeFileSync(spec, SPEC.slice(0, SPEC.indexOf('## Choices')));
    const out = await freeze();
    expect(out).toContain('CH-');
    expect(out).toContain('No choices:');
    expect(out).toContain('stage request --request-file');
    expect(out).toContain('paqad-ai spec choices brief');

    await saveRequest();
    writeFileSync(spec, SPEC);
    await search({ quotes: VERDICTS, found: [] });
    await freeze();
    expect(process.exitCode).toBeUndefined();
  });

  it('AC-83: request words stay in the local record and leave with it', async () => {
    await start('full');
    const dir = currentFeature(root, SES)!;
    expect(readRequest(root, dir)).toContain(MARKER);
    const [id] = await search({ quotes: VERDICTS, found: [LIMIT] });
    rate(id!);
    await cli(createDecisionCommand, 'resolve', id!, 'as-the-spec-says');
    await freeze();
    expect(process.exitCode).toBeUndefined();

    const holders = () =>
      readdirSync(join(root, '.paqad'), { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => join(entry.parentPath, entry.name))
        .filter((path) => readFileSync(path, 'utf8').includes(MARKER));
    const bundle = join(root, '.paqad/ledger/feature-evidence', dir);
    expect(holders().length).toBeGreaterThan(0);
    expect(holders().filter((path) => !path.startsWith(bundle))).toEqual([]);
    rmSync(bundle, { recursive: true });
    expect(holders()).toEqual([]);
    expect(existsSync(spec)).toBe(false);
  });
});
