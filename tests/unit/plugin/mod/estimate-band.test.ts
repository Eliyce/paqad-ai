import { describe, expect, it } from 'vitest';

import { tokensChip } from '../../../../runtime/claude-plugin/mod/band.ts';
import {
  buildDesktopBand,
  identityView,
} from '../../../../runtime/claude-plugin/mod/desktop-view.ts';
import { estimateText } from '../../../../runtime/claude-plugin/mod/instruments.ts';
import { parseSnapshot } from '../../../../runtime/claude-plugin/mod/model.ts';
import {
  FULL_ORD_501,
  FULL_ORD_501_COST,
  NOW,
  fileText,
  stages,
} from '../../../../runtime/claude-plugin/mod/test/fixtures.ts';

import { computeEstimate, estimateLines } from '@/cost/estimate.js';

import { bandOf, blockOf } from './band-text.ts';

const DEFAULTS = computeEstimate('/no-such-project');

function hudEstimate(estimate = DEFAULTS) {
  return {
    total: estimate.total,
    basis_line: estimate.basis.line,
    lines: estimateLines(estimate),
  };
}

function firstStage(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ...FULL_ORD_501,
    headline: { text: 'Planning', tone: 'neutral' },
    stages: stages({ planning: 'running' }),
    verdict: null,
    estimate: hudEstimate(),
    ...over,
  };
}

function stageNote(raw: Record<string, unknown>, columns: number): string | null {
  const block = blockOf(bandOf(raw, columns, 20), 'paqad-instrument-stage');
  return block?.note ? block.note.map((segment) => segment.text).join('') : null;
}

describe('the estimate in the band (EST-1, EST-3, AC-44, AC-45, AC-46)', () => {
  it('AC-44: before the first stage ends the band shows a dim estimate footnote with to, never a dash', () => {
    const note = stageNote(firstStage(), 100);
    expect(note).toBe(
      "Estimate: about 1 to 4 h · $11 to $42 · based on paqad's defaults; no history here yet",
    );
    const block = blockOf(bandOf(firstStage(), 100, 20), 'paqad-instrument-stage');
    expect(block?.note?.[0]?.dim).toBe(true);
    expect(note).not.toMatch(/ - |–|—/);
  });

  it('AC-44: the footnote goes once a stage has finished', () => {
    const later = firstStage({
      stages: stages({ planning: 'complete', specification: 'running' }),
    });
    expect(stageNote(later, 100)).toBeNull();
    expect(stageNote({ ...firstStage(), estimate: undefined }, 100)).toBeNull();
  });

  it('AC-45: at the narrowest widths the token range drops first, then the basis shortens, never removed', () => {
    for (const columns of [48, 57]) {
      const note = stageNote(firstStage(), columns)!;
      expect(note).not.toContain('tokens');
      expect(note).toContain('paqad defaults');
      expect([...note].length).toBeLessThanOrEqual(columns - 4);
    }
    const wide = estimateText(parseSnapshot(fileText(firstStage()))!, 200);
    expect(wide).toContain('tokens');
    expect(wide).toContain("based on paqad's defaults");
  });

  it('AC-45: the desktop band fits the same line to its width', () => {
    const band = buildDesktopBand({
      snapshot: parseSnapshot(fileText(firstStage())),
      unbound: false,
      unavailable: false,
      now: NOW,
      turnStartedAt: null,
      visibility: { minimised: false, closed: false, hidden: false },
      menuOpen: false,
      columns: 57,
      maxRows: 12,
    });
    expect(band.kind).toBe('feature');
    const estimate = band.kind === 'feature' ? band.estimate : null;
    expect(estimate).toContain('paqad defaults');
    expect([...estimate!].length).toBeLessThanOrEqual(57);
  });

  it('AC-46: with an estimate shown the identity row cost slot shows only money spent', () => {
    const raw = firstStage({ cost: FULL_ORD_501_COST.cost });
    const snapshot = parseSnapshot(fileText(raw))!;
    const identity = identityView(snapshot);
    const plain = identityView(parseSnapshot(fileText({ ...raw, estimate: undefined }))!);
    expect(identity.cost).toBe(plain.cost);
    expect(identity.cost).not.toBeNull();
    expect(identity.cost ?? '').not.toContain('Estimate');
    expect(identity.cost ?? '').not.toContain(' to ');
    expect(tokensChip(snapshot)).toBe(
      tokensChip(parseSnapshot(fileText({ ...raw, estimate: undefined }))),
    );
  });

  it('EST-4: the snapshot parser keeps only the total range and the basis line', () => {
    const parsed = parseSnapshot(fileText(firstStage()))!;
    expect(Object.keys(parsed.estimate!).sort()).toEqual(['basis_line', 'lines', 'total']);
    expect(
      parseSnapshot(fileText(firstStage({ estimate: { total: {} } })))!.estimate,
    ).toBeUndefined();
  });
});
