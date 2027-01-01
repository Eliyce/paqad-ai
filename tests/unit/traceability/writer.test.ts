import { mkdtempSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { rename } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PATHS } from '@/core/constants/paths.js';
import {
  readTraceabilityMap,
  writeTraceabilityMap,
  traceabilityMapPath,
} from '@/traceability/writer.js';
import { buildTraceabilityMap } from '@/traceability/map-builder.js';
import { rmSync } from 'node:fs';

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, rename: vi.fn(actual.rename) };
});

describe('traceability writer', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'paqad-traceability-'));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('writes and reads back the map round-trip', async () => {
    const map = buildTraceabilityMap({
      lane: 'graduated',
      now: () => '2026-06-08T00:00:00.000Z',
      promises: [{ promise_id: 'AC-1', description: 'x', source: 'acceptance-criterion' }],
      delivery: [{ promise_id: 'AC-1', files: ['src/x.ts'] }],
      proofs: [{ promise_id: 'AC-1', checks: ['tests/x.test.ts'] }],
      edges: [],
      codeUniverse: ['src/x.ts'],
    });

    const path = await writeTraceabilityMap(root, map);
    expect(path).toBe(traceabilityMapPath(root));

    const read = await readTraceabilityMap(root);
    expect(read).toEqual(map);
  });

  it('returns null when no map exists', async () => {
    expect(await readTraceabilityMap(root)).toBeNull();
  });

  it('returns null on a corrupt map file', async () => {
    const path = join(root, PATHS.TRACEABILITY_MAP);
    mkdirSync(join(root, PATHS.TRACEABILITY_DIR), { recursive: true });
    writeFileSync(path, '{ not json', 'utf8');
    expect(await readTraceabilityMap(root)).toBeNull();
  });

  it('writes through a unique temp name and removes it when the rename fails', async () => {
    const map = buildTraceabilityMap({
      lane: 'graduated',
      now: () => '2026-06-08T00:00:00.000Z',
      promises: [],
      delivery: [],
      proofs: [],
      edges: [],
      codeUniverse: [],
    });
    const dir = join(root, PATHS.TRACEABILITY_DIR);
    await Promise.all([writeTraceabilityMap(root, map), writeTraceabilityMap(root, map)]);
    expect(readdirSync(dir)).toEqual(['map.json']);

    const target = traceabilityMapPath(root);
    rmSync(target);
    mkdirSync(target);
    writeFileSync(join(target, 'keep'), 'x');
    await expect(writeTraceabilityMap(root, map)).rejects.toThrow();
    expect(readdirSync(dir)).toEqual(['map.json']);
  });

  it('writes the map when Windows refuses the first rename', async () => {
    const map = buildTraceabilityMap({
      lane: 'graduated',
      now: () => '2026-06-08T00:00:00.000Z',
      promises: [],
      delivery: [],
      proofs: [],
      edges: [],
      codeUniverse: [],
    });
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    vi.mocked(rename).mockClear();
    vi.mocked(rename).mockRejectedValueOnce(
      Object.assign(new Error('operation not permitted'), { code: 'EPERM' }),
    );
    Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
    try {
      await writeTraceabilityMap(root, map);
    } finally {
      Object.defineProperty(process, 'platform', platform);
    }
    expect(rename).toHaveBeenCalledTimes(2);
    expect(await readTraceabilityMap(root)).toEqual(map);
    expect(readdirSync(join(root, PATHS.TRACEABILITY_DIR))).toEqual(['map.json']);
  });
});
