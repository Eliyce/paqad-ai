import { existsSync, readFileSync } from 'node:fs';

import { join } from 'pathe';

import { stampFeatureDocument } from '@/feature-evidence/bundle-document.js';
import { listFeatureDirs } from '@/feature-evidence/enumerate.js';
import { rowRecordedAt } from '@/feature-evidence/envelope.js';
import { featureFilePath, parseFeatureDirName } from '@/feature-evidence/paths.js';
import { ESTIMATE_DOC_TYPE, ESTIMATE_SCHEMA_VERSION } from '@/feature-evidence/types.js';
import { writeFileAtomic } from '@/hud/files.js';
import { laneStages } from '@/stage-evidence/stages.js';

import {
  ESTIMATE_BUDGET_MS,
  ESTIMATE_CURRENCY,
  ESTIMATE_DEFAULT_MODEL,
  ESTIMATE_HIGH_QUANTILE,
  ESTIMATE_LOW_QUANTILE,
  ESTIMATE_MAX_BUNDLES,
  ESTIMATE_MIN_HISTORY,
  ESTIMATE_TOKEN_MIX,
  FULL_LANE_DEFAULTS,
  LANE_DEFAULT_SCALE,
} from './estimate-defaults.js';
import { PRICE_TABLE_DATE, messageUsd, priceFor } from './prices.js';

export type EstimateLane = 'fast' | 'graduated' | 'full';
export const ESTIMATE_LANES: readonly EstimateLane[] = ['fast', 'graduated', 'full'];

export interface EstimateFigures {
  wall_ms: number;
  tokens: number;
  usd: number;
}

export interface EstimateRange {
  low: EstimateFigures;
  high: EstimateFigures;
}

export interface StageEstimate extends EstimateRange {
  stage: string;
}

export type EstimateBasisKind = 'history' | 'defaults';
export type EstimateBasisReason = 'history' | 'no-history' | 'too-few' | 'too-slow';

export interface EstimateBasis {
  kind: EstimateBasisKind;
  reason: EstimateBasisReason;
  count: number;
  line: string;
}

export interface Estimate {
  lane: EstimateLane;
  basis: EstimateBasis;
  stages: StageEstimate[];
  total: EstimateRange;
  currency: typeof ESTIMATE_CURRENCY;
  price_table: string;
}

export interface EstimateActual {
  wall_ms: number | null;
  tokens: number | null;
  usd: number | null;
}

export interface EstimateOptions {
  lane?: EstimateLane;
  size?: number | null;
  clock?: () => number;
  budgetMs?: number;
  readText?: (path: string) => string | null;
}

interface PastStage {
  wall_ms: number;
  tokens: number;
  usd: number;
}

interface PastChange {
  size: number | null;
  total: EstimateFigures;
  stages: Map<string, PastStage>;
}

type Row = Record<string, unknown>;

function readTextFile(path: string): string | null {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
}

function record(value: unknown): Row | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Row)
    : null;
}

function parseJson(text: string | null): Row | null {
  if (text === null) return null;
  try {
    return record(JSON.parse(text));
  } catch {
    return null;
  }
}

function parseRows(text: string | null): Row[] {
  if (text === null) return [];
  const rows: Row[] = [];
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    const row = parseJson(line);
    if (row) rows.push(row);
  }
  return rows;
}

function count(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function isClosed(rows: readonly Row[]): boolean {
  let closed = false;
  for (const row of rows) {
    if (row.kind === 'open') closed = false;
    if (row.kind === 'close') closed = true;
  }
  return closed;
}

function laneOf(feature: Row | null, rows: readonly Row[]): EstimateLane | null {
  const fromRecord = feature?.lane;
  if (ESTIMATE_LANES.includes(fromRecord as EstimateLane)) return fromRecord as EstimateLane;
  const open = rows.find((row) => row.kind === 'open')?.lane;
  return ESTIMATE_LANES.includes(open as EstimateLane) ? (open as EstimateLane) : null;
}

function rowTime(row: Row): number | null {
  const at = Date.parse(rowRecordedAt(row) ?? '');
  return Number.isFinite(at) ? at : null;
}

function stageWalls(rows: readonly Row[]): { stages: Map<string, number>; span: number | null } {
  const started = new Map<string, number>();
  const stages = new Map<string, number>();
  let first: number | null = null;
  let last: number | null = null;
  for (const row of rows) {
    const stage = typeof row.stage === 'string' ? row.stage : null;
    const at = rowTime(row);
    if (stage === null || at === null) continue;
    if (row.kind === 'stage_start') {
      started.set(stage, at);
      if (first === null || at < first) first = at;
    } else if (row.kind === 'stage_end' && started.has(stage)) {
      const span = at - started.get(stage)!;
      started.delete(stage);
      if (span > 0) stages.set(stage, (stages.get(stage) ?? 0) + span);
      if (last === null || at > last) last = at;
    }
  }
  const span = first !== null && last !== null && last > first ? last - first : null;
  return { stages, span };
}

function changeSize(rows: readonly Row[]): number | null {
  const files = new Set<string>();
  for (const row of rows) {
    if (!Array.isArray(row.files)) continue;
    for (const file of row.files) if (typeof file === 'string') files.add(file);
  }
  return files.size > 0 ? files.size : null;
}

function tokenUsage(tokens: Row | null) {
  const input = count(tokens?.input) ?? 0;
  const output = count(tokens?.output) ?? 0;
  const cacheRead = count(tokens?.cache_read) ?? 0;
  const cacheWrite = count(tokens?.cache_write) ?? 0;
  return {
    input,
    output,
    cache_read: cacheRead,
    cache_write: cacheWrite,
    cache_write_5m: cacheWrite,
    cache_write_1h: 0,
    total: input + output + cacheRead + cacheWrite,
  };
}

export function defaultUsdPerToken(): number {
  const million = 1_000_000;
  const usd = messageUsd(
    {
      input: ESTIMATE_TOKEN_MIX.input * million,
      output: ESTIMATE_TOKEN_MIX.output * million,
      cache_read: ESTIMATE_TOKEN_MIX.cache_read * million,
      cache_write: ESTIMATE_TOKEN_MIX.cache_write * million,
      cache_write_5m: ESTIMATE_TOKEN_MIX.cache_write * million,
      cache_write_1h: 0,
      total: million,
    },
    ESTIMATE_DEFAULT_MODEL,
  );
  return (usd ?? 0) / million;
}

function usdPerToken(cost: Row): number {
  let priced = 0;
  let usd = 0;
  const lines = Array.isArray(cost.by_model) ? cost.by_model : [];
  for (const raw of lines) {
    const line = record(raw);
    const model = typeof line?.model === 'string' ? line.model : null;
    if (!line || model === null || priceFor(model) === null) continue;
    const usage = tokenUsage(record(line.tokens));
    const dollars = messageUsd(usage, model);
    if (dollars === null || usage.total === 0) continue;
    priced += usage.total;
    usd += dollars;
  }
  return priced > 0 ? usd / priced : defaultUsdPerToken();
}

function pastChange(rows: readonly Row[], cost: Row | null): PastChange | null {
  const total = count(record(cost?.tokens)?.total);
  if (!cost || total === null || total === 0) return null;
  const walls = stageWalls(rows);
  if (walls.span === null) return null;
  const rate = usdPerToken(cost);
  const stageTokens = new Map<string, number>();
  for (const raw of Array.isArray(cost.by_stage) ? cost.by_stage : []) {
    const line = record(raw);
    const tokens = count(record(line?.tokens)?.total);
    if (typeof line?.stage === 'string' && tokens !== null) stageTokens.set(line.stage, tokens);
  }
  const stages = new Map<string, PastStage>();
  for (const [stage, wall] of walls.stages) {
    const tokens = stageTokens.get(stage);
    if (tokens === undefined || tokens === 0) continue;
    stages.set(stage, { wall_ms: wall, tokens, usd: tokens * rate });
  }
  return {
    size: changeSize(rows),
    total: { wall_ms: walls.span, tokens: total, usd: total * rate },
    stages,
  };
}

interface History {
  changes: PastChange[];
  slow: boolean;
}

function readHistory(projectRoot: string, lane: EstimateLane, options: EstimateOptions): History {
  const clock = options.clock ?? (() => Date.now());
  const budget = options.budgetMs ?? ESTIMATE_BUDGET_MS;
  const readText = options.readText ?? readTextFile;
  const started = clock();
  const dirs = listFeatureDirs(projectRoot)
    .map((dir) => ({ dir, ulid: parseFeatureDirName(dir)?.ulid ?? '' }))
    .sort((a, b) => (a.ulid < b.ulid ? 1 : a.ulid > b.ulid ? -1 : 0));
  const changes: PastChange[] = [];
  let seen = 0;
  for (const { dir } of dirs) {
    if (seen >= ESTIMATE_MAX_BUNDLES) break;
    if (clock() - started > budget) return { changes, slow: true };
    const bundle = (file: 'stageEvidence' | 'cost' | 'feature') =>
      join(projectRoot, featureFilePath(dir, file));
    const rows = parseRows(readText(bundle('stageEvidence')));
    if (!isClosed(rows)) continue;
    if (laneOf(parseJson(readText(bundle('feature'))), rows) !== lane) continue;
    seen += 1;
    const past = pastChange(rows, parseJson(readText(bundle('cost'))));
    if (past) changes.push(past);
  }
  return { changes, slow: clock() - started > budget };
}

function sizeWeight(past: number | null, size: number | null | undefined): number {
  if (past === null || size === null || size === undefined || size <= 0) return 1;
  return 1 / (1 + Math.abs(Math.log(past / size)));
}

export function weightedQuantile(
  values: ReadonlyArray<{ value: number; weight: number }>,
  q: number,
): number {
  const sorted = values.filter((v) => v.weight > 0).sort((a, b) => a.value - b.value);
  if (sorted.length === 0) return 0;
  const total = sorted.reduce((sum, v) => sum + v.weight, 0);
  let seen = 0;
  for (const entry of sorted) {
    seen += entry.weight;
    if (seen / total >= q) return entry.value;
  }
  return sorted[sorted.length - 1]!.value;
}

function rangeOf(
  samples: ReadonlyArray<{ figures: EstimateFigures; weight: number }>,
): EstimateRange {
  const pick = (key: keyof EstimateFigures, q: number) =>
    weightedQuantile(
      samples.map((s) => ({ value: s.figures[key], weight: s.weight })),
      q,
    );
  return {
    low: {
      wall_ms: pick('wall_ms', ESTIMATE_LOW_QUANTILE),
      tokens: pick('tokens', ESTIMATE_LOW_QUANTILE),
      usd: pick('usd', ESTIMATE_LOW_QUANTILE),
    },
    high: {
      wall_ms: pick('wall_ms', ESTIMATE_HIGH_QUANTILE),
      tokens: pick('tokens', ESTIMATE_HIGH_QUANTILE),
      usd: pick('usd', ESTIMATE_HIGH_QUANTILE),
    },
  };
}

function rounded(range: EstimateRange): EstimateRange {
  const round = (figures: EstimateFigures): EstimateFigures => ({
    wall_ms: Math.round(figures.wall_ms),
    tokens: Math.round(figures.tokens),
    usd: Math.round(figures.usd * 100) / 100,
  });
  return { low: round(range.low), high: round(range.high) };
}

function sumRanges(ranges: readonly EstimateRange[]): EstimateRange {
  const zero = (): EstimateFigures => ({ wall_ms: 0, tokens: 0, usd: 0 });
  const total = { low: zero(), high: zero() };
  for (const range of ranges) {
    for (const side of ['low', 'high'] as const) {
      total[side].wall_ms += range[side].wall_ms;
      total[side].tokens += range[side].tokens;
      total[side].usd += range[side].usd;
    }
  }
  return total;
}

export function defaultStageEstimates(lane: EstimateLane): StageEstimate[] {
  const scale = LANE_DEFAULT_SCALE[lane];
  const rate = defaultUsdPerToken();
  const stages = new Set<string>(laneStages(lane));
  return FULL_LANE_DEFAULTS.filter((entry) => stages.has(entry.stage)).map((entry) => {
    const figures = (minutes: number, tokens: number): EstimateFigures => ({
      wall_ms: minutes * 60_000 * scale,
      tokens: tokens * scale,
      usd: tokens * scale * rate,
    });
    return {
      stage: entry.stage,
      ...rounded({
        low: figures(entry.minutes[0], entry.tokens[0]),
        high: figures(entry.minutes[1], entry.tokens[1]),
      }),
    };
  });
}

export function basisLine(
  basis: Pick<EstimateBasis, 'kind' | 'reason' | 'count'>,
  lane: EstimateLane,
): string {
  if (basis.kind === 'history') {
    return `based on ${basis.count} past ${lane}-lane change${basis.count === 1 ? '' : 's'} in this project`;
  }
  if (basis.reason === 'too-slow') {
    return "based on paqad's defaults; this project's history took too long to read";
  }
  if (basis.reason === 'too-few') {
    return `based on paqad's defaults; only ${basis.count} past ${lane}-lane change${basis.count === 1 ? '' : 's'} here yet`;
  }
  return "based on paqad's defaults; no history here yet";
}

function defaultsEstimate(
  lane: EstimateLane,
  reason: Exclude<EstimateBasisReason, 'history'>,
  count: number,
): Estimate {
  const stages = defaultStageEstimates(lane);
  return {
    lane,
    basis: {
      kind: 'defaults',
      reason,
      count,
      line: basisLine({ kind: 'defaults', reason, count }, lane),
    },
    stages,
    total: rounded(sumRanges(stages)),
    currency: ESTIMATE_CURRENCY,
    price_table: PRICE_TABLE_DATE,
  };
}

export function computeEstimate(projectRoot: string, options: EstimateOptions = {}): Estimate {
  const lane = options.lane ?? 'full';
  let history: History;
  try {
    history = readHistory(projectRoot, lane, options);
  } catch {
    return defaultsEstimate(lane, 'no-history', 0);
  }
  if (history.slow) return defaultsEstimate(lane, 'too-slow', history.changes.length);
  const changes = history.changes;
  if (changes.length < ESTIMATE_MIN_HISTORY) {
    return defaultsEstimate(lane, changes.length === 0 ? 'no-history' : 'too-few', changes.length);
  }
  const weighted = changes.map((change) => ({
    change,
    weight: sizeWeight(change.size, options.size),
  }));
  const defaults = new Map(defaultStageEstimates(lane).map((entry) => [entry.stage, entry]));
  const stages: StageEstimate[] = laneStages(lane).map((stage) => {
    const samples = weighted.flatMap(({ change, weight }) => {
      const past = change.stages.get(stage);
      return past ? [{ figures: past, weight }] : [];
    });
    if (samples.length === 0) {
      const fallback = defaults.get(stage);
      return fallback ?? { stage, ...rounded(rangeOf([])) };
    }
    return { stage, ...rounded(rangeOf(samples)) };
  });
  const count = changes.length;
  return {
    lane,
    basis: {
      kind: 'history',
      reason: 'history',
      count,
      line: basisLine({ kind: 'history', reason: 'history', count }, lane),
    },
    stages,
    total: rounded(
      rangeOf(weighted.map(({ change, weight }) => ({ figures: change.total, weight }))),
    ),
    currency: ESTIMATE_CURRENCY,
    price_table: PRICE_TABLE_DATE,
  };
}

function hours(ms: number): number {
  return ms / 3_600_000;
}

export function wallRangeText(low: number, high: number): string {
  if (hours(high) < 1) {
    const lo = Math.max(1, Math.round(low / 60_000));
    const hi = Math.max(lo, Math.round(high / 60_000));
    return lo === hi ? `${lo} min` : `${lo} to ${hi} min`;
  }
  const lo = Math.max(0.5, Math.round(hours(low) * 2) / 2);
  const hi = Math.max(lo, Math.round(hours(high) * 2) / 2);
  return lo === hi ? `${lo} h` : `${lo} to ${hi} h`;
}

function tokenText(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (tokens >= 1_000) return `${Math.round(tokens / 1_000)}K`;
  return String(Math.round(tokens));
}

export function tokenRangeText(low: number, high: number): string {
  const lo = tokenText(low);
  const hi = tokenText(high);
  return lo === hi ? `${lo} tokens` : `${lo} to ${hi} tokens`;
}

function dollars(usd: number, up: boolean): string {
  if (usd < 10) return `$${(Math.round(usd * 100) / 100).toFixed(2).replace(/\.00$/, '')}`;
  return `$${up ? Math.ceil(usd) : Math.floor(usd)}`;
}

export function moneyRangeText(low: number, high: number): string {
  const lo = dollars(low, false);
  const hi = dollars(high, true);
  return lo === hi ? lo : `${lo} to ${hi}`;
}

export function shortBasis(basis: Pick<EstimateBasis, 'kind' | 'count'>): string {
  return basis.kind === 'history' ? `${basis.count} past changes` : 'paqad defaults';
}

function bandBasis(basis: EstimateBasis): string {
  return basis.line.replace(/ in this project$/, '');
}

export interface EstimateLineInput {
  total: EstimateRange;
  basis: EstimateBasis;
}

export function estimateLines(estimate: EstimateLineInput): string[] {
  const { low, high } = estimate.total;
  const wall = wallRangeText(low.wall_ms, high.wall_ms);
  const tokens = tokenRangeText(low.tokens, high.tokens);
  const money = moneyRangeText(low.usd, high.usd);
  const basis = bandBasis(estimate.basis);
  const short = shortBasis(estimate.basis);
  return [
    `Estimate: about ${wall} · ${tokens} · ${money} · ${basis}`,
    `Estimate: about ${wall} · ${money} · ${basis}`,
    `Estimate: about ${wall} · ${money} · ${short}`,
    `Est. ${wall} · ${money} · ${short}`,
  ];
}

export function estimateLine(estimate: EstimateLineInput, columns?: number): string {
  const lines = estimateLines(estimate);
  if (columns === undefined) return lines[0]!;
  return lines.find((line) => [...line].length <= columns) ?? lines[lines.length - 1]!;
}

export function estimateStageLines(estimate: Estimate): string[] {
  return estimate.stages.map(
    (stage) =>
      `${stage.stage.replace(/_/g, ' ')}: about ${wallRangeText(stage.low.wall_ms, stage.high.wall_ms)} · ${tokenRangeText(stage.low.tokens, stage.high.tokens)} · ${moneyRangeText(stage.low.usd, stage.high.usd)}`,
  );
}

export function estimateReport(estimate: Estimate): string[] {
  return [
    estimateLine(estimate),
    ...estimateStageLines(estimate).map((line) => `  ${line}`),
    `Money at API prices of ${estimate.price_table}; the estimate never blocks or pauses the lane.`,
  ];
}

function actualWall(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 60) return `${minutes} min`;
  return `${Math.round((ms / 3_600_000) * 10) / 10} h`;
}

export function actualLine(actual: EstimateActual): string {
  const parts = [
    actual.wall_ms === null ? 'time not recorded' : actualWall(actual.wall_ms),
    actual.tokens === null ? 'tokens not recorded' : `${tokenText(actual.tokens)} tokens`,
    actual.usd === null ? 'money not priced' : dollars(actual.usd, true),
  ];
  return `Actual: ${parts.join(' · ')}`;
}

export function estimateVersusActualLines(
  estimate: EstimateLineInput,
  actual: EstimateActual,
): string[] {
  return [estimateLine(estimate), actualLine(actual)];
}

export function changeActual(rows: readonly unknown[], cost: unknown): EstimateActual {
  const stageRows = rows.map(record).filter((row): row is Row => row !== null);
  const costRecord = record(cost);
  const tokens = count(record(costRecord?.tokens)?.total);
  const known = tokens !== null && tokens > 0 ? tokens : null;
  return {
    wall_ms: stageWalls(stageRows).span,
    tokens: known,
    usd: costRecord && known !== null ? known * usdPerToken(costRecord) : null,
  };
}

export function readChangeActual(projectRoot: string, dirName: string): EstimateActual {
  return changeActual(
    parseRows(readTextFile(join(projectRoot, featureFilePath(dirName, 'stageEvidence')))),
    parseJson(readTextFile(join(projectRoot, featureFilePath(dirName, 'cost')))),
  );
}

export interface EstimateDocument extends Record<string, unknown> {
  basis: { kind: EstimateBasisKind; reason: EstimateBasisReason; count: number; line: string };
  stages: StageEstimate[];
  total: EstimateRange;
  currency: typeof ESTIMATE_CURRENCY;
  price_table: string;
}

export function estimatePath(projectRoot: string, dirName: string): string {
  return join(projectRoot, featureFilePath(dirName, 'estimate'));
}

export function writeEstimate(
  projectRoot: string,
  dirName: string,
  estimate: Estimate,
  sessionId?: string | null,
): string | null {
  const path = estimatePath(projectRoot, dirName);
  if (existsSync(path)) return null;
  const body: EstimateDocument = {
    basis: { ...estimate.basis },
    stages: estimate.stages,
    total: estimate.total,
    currency: estimate.currency,
    price_table: estimate.price_table,
  };
  const document = stampFeatureDocument({
    projectRoot,
    dirName,
    docType: ESTIMATE_DOC_TYPE,
    schemaVersion: ESTIMATE_SCHEMA_VERSION,
    sessionId,
    body,
  });
  writeFileAtomic(path, `${JSON.stringify(document, null, 2)}\n`);
  return path;
}

export function readEstimate(projectRoot: string, dirName: string): EstimateDocument | null {
  const doc = parseJson(readTextFile(estimatePath(projectRoot, dirName)));
  if (!doc || doc.doc_type !== ESTIMATE_DOC_TYPE) return null;
  const total = record(doc.total);
  const basis = record(doc.basis);
  if (!total || !basis || typeof basis.line !== 'string') return null;
  return doc as unknown as EstimateDocument;
}

export function estimateAtFirstStage(
  projectRoot: string,
  dirName: string,
  sessionId?: string | null,
  options: Omit<EstimateOptions, 'lane'> = {},
): string | null {
  try {
    if (existsSync(estimatePath(projectRoot, dirName))) return null;
    const rows = parseRows(
      readTextFile(join(projectRoot, featureFilePath(dirName, 'stageEvidence'))),
    );
    const feature = parseJson(readTextFile(join(projectRoot, featureFilePath(dirName, 'feature'))));
    if (laneOf(feature, rows) !== 'full') return null;
    if (rows.some((row) => row.kind === 'stage_end')) return null;
    return writeEstimate(
      projectRoot,
      dirName,
      computeEstimate(projectRoot, { ...options, lane: 'full' }),
      sessionId,
    );
  } catch {
    return null;
  }
}
