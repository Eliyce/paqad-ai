import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import Ajv, { type ValidateFunction } from 'ajv';
import { execa } from 'execa';
import fg from 'fast-glob';
import { afterEach, describe, expect, it } from 'vitest';

import {
  changeCostWindow,
  computeChangeCost,
  updateCostCache,
  writeChangeCost,
} from '@/cost/change-cost.js';
import { createPendingDecision } from '@/decisions/authoring.js';
import { featureChangeKey, featureFilePath } from '@/feature-evidence/paths.js';
import {
  READ_SURFACE_SCHEMA_DIR,
  readSurfaceSchemas,
  renderReadSurfaceSchema,
  toReaderSchema,
} from '@/feature-evidence/read-surface.js';
import {
  validateCostRecord,
  validateEstimateRecord,
  validateFeatureRecord,
  COST_RECORD_SCHEMA,
} from '@/feature-evidence/schema.js';
import { computeEstimate, writeEstimate } from '@/cost/estimate.js';
import { writeRuleStopRecord } from '@/hud/last-block.js';
import { HUD_SNAPSHOT_JSON_SCHEMA } from '@/hud/snapshot-schema.js';
import { writeHudSnapshot } from '@/hud/snapshot.js';
import { recordMarkedStage } from '@/stage-evidence/live-writer.js';
import { validateStageEvidenceRow } from '@/stage-evidence/schema.js';

import { DIR, SES, assistant, writeStageRows, writeTranscript } from '../cost/cost.fixture.js';
import {
  cleanupScopeFixtures,
  openChangeHere,
  repoRoot,
  runStage,
  startOnly,
} from '../hud/scope-fixtures.js';
import {
  checkReport,
  staleSchemaFiles,
  syncSchemaFiles,
  // @ts-expect-error -- pure JS helper shared with the runnable build-read-surface-schemas.mjs script
} from '../../../scripts/lib/read-surface-schemas.mjs';

const REPO = join(__dirname, '..', '..', '..');
const SCHEMA_DIR = join(REPO, READ_SURFACE_SCHEMA_DIR);
const NOW = () => new Date('2026-11-30T09:00:00.000Z');

const temps: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'paqad-read-surface-'));
  temps.push(dir);
  return dir;
}
afterEach(() => {
  while (temps.length > 0) rmSync(temps.pop()!, { recursive: true, force: true });
  cleanupScopeFixtures();
});

function generatedFiles(): Array<{ file: string; content: string }> {
  return readSurfaceSchemas().map((entry) => ({
    file: entry.file,
    content: renderReadSurfaceSchema(entry),
  }));
}

function readJson(path: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
}

const readerAjv = new Ajv({ allErrors: true, allowUnionTypes: true });
const readers = new Map<string, ValidateFunction>();
function reader(name: string): ValidateFunction {
  let validate = readers.get(name);
  if (!validate) {
    validate = readerAjv.compile(readJson(join(SCHEMA_DIR, `${name}.schema.json`)));
    readers.set(name, validate);
  }
  return validate;
}

function readerErrors(name: string, value: unknown): string[] {
  const validate = reader(name);
  return validate(value)
    ? []
    : (validate.errors ?? []).map((error) => `${error.instancePath} ${error.message}`);
}

const NAMES = ['cost', 'estimate', 'feature', 'heartbeat', 'hud-snapshot', 'stage-evidence'];

describe('read-surface schemas (RS-2, RS-3, AC-5)', () => {
  it('AC-5: every generated schema has an $id of the form paqad://schemas/<name>.json', () => {
    const entries = readSurfaceSchemas();
    expect(entries.map((entry) => entry.name)).toEqual(NAMES);
    for (const entry of entries) {
      expect(entry.schema.$id).toBe(`paqad://schemas/${entry.name}.json`);
      expect(entry.file).toBe(`${entry.name}.schema.json`);
      const committed = readJson(join(SCHEMA_DIR, entry.file));
      expect(committed.$id).toMatch(/^paqad:\/\/schemas\/[a-z0-9-]+\.json$/);
      expect(JSON.stringify(committed)).not.toMatch(/"\$id":\s*"https?:/);
    }
  });

  it('RS-2: the committed folder holds exactly the generated schemas, byte for byte', () => {
    expect(staleSchemaFiles(SCHEMA_DIR, generatedFiles())).toEqual([]);
    expect(fg.sync('*.schema.json', { cwd: SCHEMA_DIR }).sort()).toEqual(
      NAMES.map((name) => `${name}.schema.json`),
    );
  });

  it('RS-3: generation is deterministic and leaves no writer-only keyword behind', () => {
    expect(generatedFiles()).toEqual(generatedFiles());
    for (const { content } of generatedFiles()) {
      expect(content).not.toContain('"nullable"');
      expect(content).not.toContain('"additionalProperties": false');
    }
  });

  it('RS-3: the snapshot schema is the typed in-code object, turned into plain JSON Schema', () => {
    const published = toReaderSchema(HUD_SNAPSHOT_JSON_SCHEMA);
    const workflow = (published.properties as Record<string, Record<string, unknown>>).workflow;
    expect(workflow?.type).toEqual(['object', 'null']);
    const rung = (published.properties as Record<string, Record<string, unknown>>).rung;
    expect(rung).toEqual({
      type: ['string', 'null'],
      enum: ['done', 'committed', 'pr-open', null],
    });
  });

  it('RS-7: a published schema drops additionalProperties: false but keeps a typed map', () => {
    const relaxed = toReaderSchema({
      type: 'object',
      additionalProperties: false,
      properties: {
        counts: { type: 'object', additionalProperties: { type: 'number' } },
        either: { anyOf: [{ type: 'string' }, { type: 'null', nullable: true }] },
        maybe: { oneOf: [{ type: 'string' }, { type: 'number' }], nullable: true },
        fixed: { type: 'string', const: 'x', nullable: true },
        several: { type: ['string', 'number'], enum: ['a', 1], nullable: true },
      },
    });
    expect(relaxed).toEqual({
      type: 'object',
      properties: {
        counts: { type: 'object', additionalProperties: { type: 'number' } },
        either: { type: ['string', 'null'] },
        maybe: { anyOf: [{ oneOf: [{ type: 'string' }, { type: 'number' }] }, { type: 'null' }] },
        fixed: { anyOf: [{ type: 'string', const: 'x' }, { type: 'null' }] },
        several: { type: ['string', 'number', 'null'], enum: ['a', 1, null] },
      },
    });
    expect(toReaderSchema(COST_RECORD_SCHEMA)).not.toHaveProperty('$id');
  });
});

describe('the --check mode (AC-3)', () => {
  it('AC-3: names a hand-edited schema and exits non-zero', () => {
    const dir = tempDir();
    const files = generatedFiles();
    syncSchemaFiles({ dir, files, check: false });
    expect(staleSchemaFiles(dir, files)).toEqual([]);
    writeFileSync(join(dir, 'cost.schema.json'), `${files[0]!.content} `, 'utf8');
    const result = syncSchemaFiles({ dir, files, check: true });
    expect(result.stale).toEqual(['cost.schema.json']);
    expect(result.written).toEqual([]);
    const report = checkReport(result.stale, READ_SURFACE_SCHEMA_DIR);
    expect(report.ok).toBe(false);
    expect(report.message).toContain(`${READ_SURFACE_SCHEMA_DIR}/cost.schema.json`);
  });

  it('AC-3: names a schema whose source changed but was not regenerated', () => {
    const dir = tempDir();
    syncSchemaFiles({ dir, files: generatedFiles(), check: false });
    const changed = generatedFiles().map((file) =>
      file.file === 'feature.schema.json'
        ? { ...file, content: file.content.replace('"title"', '"t"') }
        : file,
    );
    expect(staleSchemaFiles(dir, changed)).toEqual(['feature.schema.json']);
  });

  it('AC-3: names a missing schema and a schema no source produces any more', () => {
    const dir = tempDir();
    const files = generatedFiles();
    syncSchemaFiles({ dir, files: files.slice(1), check: false });
    writeFileSync(join(dir, 'retired.schema.json'), '{}\n', 'utf8');
    expect(staleSchemaFiles(dir, files)).toEqual(['cost.schema.json', 'retired.schema.json']);
    const result = syncSchemaFiles({ dir, files, check: false });
    expect(result.written).toEqual(['cost.schema.json']);
    expect(result.removed).toEqual(['retired.schema.json']);
    expect(staleSchemaFiles(dir, files)).toEqual([]);
    expect(checkReport([], READ_SURFACE_SCHEMA_DIR).ok).toBe(true);
  });

  it('AC-3: an empty or missing folder reports every schema as stale', () => {
    expect(staleSchemaFiles(join(tempDir(), 'absent'), generatedFiles())).toEqual(
      NAMES.map((name) => `${name}.schema.json`),
    );
  });
});

describe('the generator script (AC-3)', () => {
  function fakeRepo(withDist: boolean): string {
    const root = tempDir();
    mkdirSync(join(root, 'scripts', 'lib'), { recursive: true });
    copyFileSync(
      join(REPO, 'scripts', 'build-read-surface-schemas.mjs'),
      join(root, 'scripts', 'build-read-surface-schemas.mjs'),
    );
    copyFileSync(
      join(REPO, 'scripts', 'lib', 'read-surface-schemas.mjs'),
      join(root, 'scripts', 'lib', 'read-surface-schemas.mjs'),
    );
    if (withDist) {
      mkdirSync(join(root, 'dist', 'feature-evidence'), { recursive: true });
      writeFileSync(
        join(root, 'dist', 'feature-evidence', 'read-surface.js'),
        [
          "export const READ_SURFACE_SCHEMA_DIR = 'out';",
          "export const readSurfaceSchemas = () => [{ name: 'one', file: 'one.schema.json', schema: { $id: 'paqad://schemas/one.json' } }];",
          'export const renderReadSurfaceSchema = (entry) => `${JSON.stringify(entry.schema)}\\n`;',
          '',
        ].join('\n'),
        'utf8',
      );
    }
    return root;
  }

  function run(root: string, ...args: string[]) {
    return execa('node', [join(root, 'scripts', 'build-read-surface-schemas.mjs'), ...args], {
      cwd: root,
      reject: false,
    });
  }

  it('AC-3: --check exits non-zero naming the stale file, and passes once regenerated', async () => {
    const root = fakeRepo(true);
    const stale = await run(root, '--check');
    expect(stale.exitCode).toBe(1);
    expect(stale.stderr).toContain('out/one.schema.json');
    const built = await run(root);
    expect(built.exitCode).toBe(0);
    expect(built.stdout).toContain('out/one.schema.json');
    expect((await run(root, '--check')).exitCode).toBe(0);
    writeFileSync(join(root, 'out', 'one.schema.json'), '{"$id":"edited"}\n', 'utf8');
    const edited = await run(root, '--check');
    expect(edited.exitCode).toBe(1);
    expect(edited.stderr).toContain('out/one.schema.json');
  });

  it('AC-3: refuses to run before the build and says so', async () => {
    const result = await run(fakeRepo(false), '--check');
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('run `pnpm run build` first');
  });
});

describe('conformance samples (RS-4, AC-2)', () => {
  it.each(NAMES)('AC-2: the %s pass sample passes and its fail sample fails', (name) => {
    const pass = readJson(join(SCHEMA_DIR, 'samples', `${name}.pass.json`));
    const fail = readJson(join(SCHEMA_DIR, 'samples', `${name}.fail.json`));
    expect(readerErrors(name, pass)).toEqual([]);
    expect(readerErrors(name, fail)).not.toEqual([]);
    expect(pass).toHaveProperty('later_optional_field');
  });

  it('RS-4: every sample file belongs to a published schema', () => {
    const samples = fg.sync('*.json', { cwd: join(SCHEMA_DIR, 'samples') }).sort();
    expect(samples).toEqual(NAMES.flatMap((name) => [`${name}.fail.json`, `${name}.pass.json`]));
  });

  it('RS-7: an unknown major fails the schema, so a reader shows status unknown', () => {
    const snapshot = readJson(join(SCHEMA_DIR, 'samples', 'hud-snapshot.pass.json'));
    expect(readerErrors('hud-snapshot', { ...snapshot, schema: 'paqad.hud/4' })).not.toEqual([]);
    const cost = readJson(join(SCHEMA_DIR, 'samples', 'cost.pass.json'));
    expect(readerErrors('cost', { ...cost, schema_version: 2 })).not.toEqual([]);
    const row = readJson(join(SCHEMA_DIR, 'samples', 'stage-evidence.pass.json'));
    expect(readerErrors('stage-evidence', { ...row, schema_version: 9 })).not.toEqual([]);
  });
});

describe("writers' real output against the published schemas (RS-4, AC-2)", () => {
  function changeWithHistory(): { root: string; dir: string } {
    const root = repoRoot();
    const dir = openChangeHere(root, 'ses-rs', 'ORD-9 read surface', 'full');
    runStage(root, 'ses-rs', 'planning');
    startOnly(root, 'ses-rs', 'specification');
    return { root, dir };
  }

  it('AC-2: the HUD snapshot of an idle project and of a running change both pass', () => {
    const idle = repoRoot();
    expect(
      readerErrors('hud-snapshot', writeHudSnapshot(idle, 'ses-idle', { now: NOW }).snapshot),
    ).toEqual([]);
    const { root, dir } = changeWithHistory();
    createPendingDecision(root, {
      category: 'spec.question',
      title: 'Keep the export button?',
      context: 'The export moves into the menu.',
      options: [
        { option_key: 'keep', label: 'Keep it' },
        { option_key: 'drop', label: 'Drop it' },
      ],
      change: featureChangeKey(dir),
    });
    writeRuleStopRecord({
      projectRoot: root,
      sessionId: 'ses-rs',
      rule: 'RL-1',
      title: 'No comments',
      file: 'src/x.ts',
      toolUseId: 'tu_1',
      managed: false,
      now: NOW,
      token: 't1',
    });
    const { path, snapshot } = writeHudSnapshot(root, 'ses-rs', { now: NOW });
    expect(snapshot.change).not.toBeNull();
    expect(snapshot.last_block).not.toBeNull();
    expect(readerErrors('hud-snapshot', readJson(path))).toEqual([]);
  });

  it('AC-2: feature.json and every stage-evidence row written for a change pass', () => {
    const { root, dir } = changeWithHistory();
    const feature = readJson(join(root, featureFilePath(dir, 'feature')));
    expect(validateFeatureRecord(feature)).toEqual([]);
    expect(readerErrors('feature', feature)).toEqual([]);
    const rows = readFileSync(join(root, featureFilePath(dir, 'stageEvidence')), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(rows.map((row) => row.kind)).toEqual([
      'open',
      'stage_start',
      'stage_end',
      'stage_start',
    ]);
    for (const row of rows) {
      expect(validateStageEvidenceRow(row)).toEqual([]);
      expect(readerErrors('stage-evidence', row)).toEqual([]);
    }
  });

  it('AC-2: a stage_end row that carries a checkpoint commit id passes, and a malformed id fails', () => {
    const root = repoRoot();
    const dir = openChangeHere(root, 'ses-cp', 'ORD-8 checkpoint row', 'full');
    writeFileSync(join(root, 'notes.txt'), 'work in progress\n');
    expect(
      recordMarkedStage(root, { sessionId: 'ses-cp', stage: 'planning', phase: 'start' }).ok,
    ).toBe(true);
    expect(
      recordMarkedStage(root, { sessionId: 'ses-cp', stage: 'planning', phase: 'end' }).ok,
    ).toBe(true);
    const row = readFileSync(join(root, featureFilePath(dir, 'stageEvidence')), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .find((entry) => entry.kind === 'stage_end')!;
    expect(row.checkpoint).toMatch(/^[0-9a-f]{40}$/);
    expect(validateStageEvidenceRow(row)).toEqual([]);
    expect(readerErrors('stage-evidence', row)).toEqual([]);
    const broken = { ...row, checkpoint: 'not-a-commit' };
    expect(validateStageEvidenceRow(broken)).not.toEqual([]);
    expect(readerErrors('stage-evidence', broken)).not.toEqual([]);
  });

  it('AC-2: an older stage row (schema_version 2) still passes the published row schema', () => {
    const root = tempDir();
    const dir = writeStageRows(root, [['open', '10:00']]);
    const row = JSON.parse(readFileSync(join(dir, 'stage-evidence.jsonl'), 'utf8')) as Record<
      string,
      unknown
    >;
    const legacy = { ...row, content_hash: 'a'.repeat(64) };
    expect(validateStageEvidenceRow(legacy)).toEqual([]);
    expect(readerErrors('stage-evidence', legacy)).toEqual([]);
  });

  it('AC-2: the cost.json writeChangeCost writes passes', () => {
    const root = tempDir();
    writeStageRows(root, [
      ['open', '10:00'],
      ['stage_start', '10:01', 'planning'],
      ['stage_end', '10:20', 'planning'],
    ]);
    const main = writeTranscript(root, 'main', [
      assistant('m1', '10:02', { input: 10, output: 200, cacheRead: 3000, cacheWrite: 400 }),
    ]);
    updateCostCache({
      projectRoot: root,
      sessionId: SES,
      dirName: DIR,
      payload: { transcript_path: main },
      floor: changeCostWindow(root, DIR, NOW)!.from,
    });
    const record = computeChangeCost(root, DIR, { now: NOW });
    expect(record?.tokens.total).toBe(3610);
    const doc = readJson(writeChangeCost(root, DIR, record!, SES));
    expect(validateCostRecord(doc)).toEqual([]);
    expect(readerErrors('cost', doc)).toEqual([]);
  });

  it('AC-2: the estimate.json writeEstimate writes passes (EST-4)', () => {
    const root = tempDir();
    writeStageRows(root, [['open', '10:00']]);
    const path = writeEstimate(
      root,
      DIR,
      computeEstimate(root, { lane: 'full', clock: () => 0 }),
      SES,
    );
    const doc = readJson(path!);
    expect(doc.doc_type).toBe('paqad.estimate');
    expect(doc.schema_version).toBe(1);
    expect(validateEstimateRecord(doc)).toEqual([]);
    expect(readerErrors('estimate', doc)).toEqual([]);
    expect(
      writeEstimate(root, DIR, computeEstimate(root, { lane: 'full', clock: () => 0 }), SES),
    ).toBeNull();
  });

  it('RS-7: an unknown field fails the strict writer schema but passes the published one', () => {
    const { root, dir } = changeWithHistory();
    const feature = { ...readJson(join(root, featureFilePath(dir, 'feature'))), added_later: 1 };
    expect(validateFeatureRecord(feature)).not.toEqual([]);
    expect(readerErrors('feature', feature)).toEqual([]);
    const snapshot = { ...writeHudSnapshot(root, 'ses-rs', { now: NOW }).snapshot, added_later: 1 };
    expect(readerErrors('hud-snapshot', snapshot)).toEqual([]);
  });
});
