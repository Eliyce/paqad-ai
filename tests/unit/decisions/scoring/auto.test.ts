import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  autoAppliesToChange,
  autoDecisionsEnabled,
  recordAutoAtStart,
} from '@/decisions/scoring/auto.js';

describe('AC-21 the auto setting is off unless it is switched on', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'paqad-auto-'));
    mkdirSync(join(root, '.paqad/configs'), { recursive: true });
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  function setAuto(value: boolean): void {
    writeFileSync(
      join(root, '.paqad/configs/decisions.yaml'),
      `schema_version: 1\nauto: ${value}\n`,
    );
  }

  it('defaults to off', () => {
    expect(autoDecisionsEnabled(root, {})).toBe(false);
    expect(autoAppliesToChange(root, 'a-change', {})).toBe(false);
  });

  it('reads the team file and the environment variable', () => {
    setAuto(true);
    expect(autoDecisionsEnabled(root, {})).toBe(true);
    expect(autoDecisionsEnabled(root, { PAQAD_AUTO_DECISIONS: 'false' })).toBe(false);
    rmSync(join(root, '.paqad/configs/decisions.yaml'));
    expect(autoDecisionsEnabled(root, { PAQAD_AUTO_DECISIONS: 'true' })).toBe(true);
  });

  it('does not apply to a change that started before auto was switched on', () => {
    recordAutoAtStart(root, 'early-change');
    setAuto(true);
    expect(autoAppliesToChange(root, 'early-change', {})).toBe(false);
    recordAutoAtStart(root, 'late-change');
    expect(autoAppliesToChange(root, 'late-change', {})).toBe(true);
  });

  it('applies to a change that started with auto on, until it is switched off', () => {
    setAuto(true);
    recordAutoAtStart(root, 'a-change');
    recordAutoAtStart(root, 'a-change');
    expect(autoAppliesToChange(root, 'a-change', {})).toBe(true);
    setAuto(false);
    expect(autoAppliesToChange(root, 'a-change', {})).toBe(false);
    expect(autoAppliesToChange(root, null, {})).toBe(false);
  });
});
