import { afterEach, describe, expect, it } from 'vitest';

import { buildHudSnapshot } from '@/hud/snapshot.js';

import { laneMode } from '../../../../runtime/claude-plugin/mod/band';
import { parseSnapshot } from '../../../../runtime/claude-plugin/mod/model';
import { brandSegment, setBrandName } from '../../../../runtime/claude-plugin/mod/shell';
import { writeBundleYaml } from '../../_helpers/bundle-fixture.js';
import { useTempRoots } from '../../_helpers/temp-roots.js';

const tempRoot = useTempRoots('paqad-band-name-');

afterEach(() => setBrandName(undefined));

function snapshotText(extra: Record<string, unknown>): string {
  return JSON.stringify({
    schema: 'paqad.hud/v1',
    session_id: 'ses-1',
    generated_at: '2026-11-30T00:00:00.000Z',
    scope: { qualified: true, reason: 'feature' },
    active: true,
    lane: 'full',
    stages: [],
    ...extra,
  });
}

describe('the HUD band takes the display name from the snapshot (AC-6, AC-7)', () => {
  it('AC-6 a snapshot with display_name Acme draws Acme on the band', () => {
    const snapshot = parseSnapshot(snapshotText({ display_name: 'Acme' }));
    expect(snapshot?.display_name).toBe('Acme');
    expect(brandSegment('ok').text).toBe('Acme');
    expect(laneMode(snapshot)).toBe('Acme full lane');
  });

  it('AC-7 a snapshot without display_name draws paqad as today', () => {
    const snapshot = parseSnapshot(snapshotText({}));
    expect(brandSegment('ok').text).toBe('paqad');
    expect(laneMode(snapshot)).toBe('paqad full lane');
  });

  it('AC-6 AC-7 the snapshot carries display_name only when bundle.yaml names another product', () => {
    const plain = tempRoot();
    expect(buildHudSnapshot(plain, null).display_name).toBeUndefined();
    const acme = tempRoot();
    writeBundleYaml(acme);
    expect(buildHudSnapshot(acme, null).display_name).toBe('Acme');
  });
});
