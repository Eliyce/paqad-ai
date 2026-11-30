import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const SESSION = 'ses_estimate';

export function ulidAt(index: number): string {
  return `01M5AZ6RTF8YZ1MY304K${String(index).padStart(6, '0')}`;
}

export function bundleDir(index: number): string {
  return `past-change-${ulidAt(index)}`;
}

export interface PastBundle {
  index: number;
  lane?: 'fast' | 'graduated' | 'full';
  closed?: boolean;
  stageMinutes?: Record<string, number>;
  tokens?: number | null;
  stageTokens?: Record<string, number>;
  model?: string;
  files?: string[];
  transcripts?: boolean;
}

const STAGES = [
  'planning',
  'specification',
  'development',
  'review',
  'checks',
  'documentation_sync',
];

function row(ulid: string, at: Date, fields: Record<string, unknown>): string {
  return JSON.stringify({
    schema_version: 3,
    doc_type: 'paqad.stage-evidence',
    change: ulid,
    session_id: SESSION,
    recorded_at: at.toISOString(),
    content_hash: 'a'.repeat(64),
    agent: 'orchestrator',
    ...fields,
  });
}

export function writePastBundle(root: string, bundle: PastBundle): string {
  const dir = bundleDir(bundle.index);
  const ulid = ulidAt(bundle.index);
  const path = join(root, '.paqad/ledger/feature-evidence', dir);
  mkdirSync(path, { recursive: true });
  const minutes = bundle.stageMinutes ?? Object.fromEntries(STAGES.map((stage) => [stage, 10]));
  let clock = Date.parse('2026-10-01T09:00:00.000Z') + bundle.index * 86_400_000;
  const rows = [row(ulid, new Date(clock), { kind: 'open' })];
  for (const [stage, length] of Object.entries(minutes)) {
    rows.push(row(ulid, new Date(clock), { kind: 'stage_start', stage }));
    clock += length * 60_000;
    rows.push(
      row(ulid, new Date(clock), {
        kind: 'stage_end',
        stage,
        ...(stage === 'development' && bundle.files ? { files: bundle.files } : {}),
      }),
    );
  }
  if (bundle.closed !== false) rows.push(row(ulid, new Date(clock), { kind: 'close' }));
  writeFileSync(join(path, 'stage-evidence.jsonl'), `${rows.join('\n')}\n`);
  writeFileSync(
    join(path, 'feature.json'),
    `${JSON.stringify({ schema_version: 2, doc_type: 'paqad.feature', lane: bundle.lane ?? 'full' })}\n`,
  );
  if (bundle.tokens !== null) {
    const total = bundle.tokens ?? 6_000_000;
    const stageTokens =
      bundle.stageTokens ??
      Object.fromEntries(Object.keys(minutes).map((stage) => [stage, total / 6]));
    const tokens = (n: number) => ({
      input: 0,
      output: 0,
      cache_read: n,
      cache_write: 0,
      total: n,
    });
    writeFileSync(
      join(path, 'cost.json'),
      `${JSON.stringify({
        schema: 'paqad.cost/1',
        tokens: tokens(total),
        usd: null,
        by_model: [{ model: bundle.model ?? 'claude-opus-5-5', tokens: tokens(total), usd: null }],
        by_stage: Object.entries(stageTokens).map(([stage, n]) => ({
          stage,
          tokens: tokens(n),
          usd: null,
        })),
      })}\n`,
    );
  }
  if (bundle.transcripts) {
    const transcripts = join(path, 'transcripts');
    mkdirSync(transcripts, { recursive: true });
    writeFileSync(join(transcripts, 'main.jsonl'), '{"type":"assistant"}\n');
    writeFileSync(join(path, 'transcript.jsonl'), '{"type":"assistant"}\n');
  }
  return dir;
}

export function writePastBundles(root: string, count: number, from = 1): string[] {
  return Array.from({ length: count }, (_, offset) =>
    writePastBundle(root, { index: from + offset }),
  );
}
