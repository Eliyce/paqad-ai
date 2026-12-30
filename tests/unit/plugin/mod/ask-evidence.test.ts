import { describe, expect, it } from 'vitest';

import {
  EVIDENCE_CATEGORIES,
  OTHER_EVIDENCE_ROWS,
  TERMINAL_EVIDENCE_ROWS,
  cardFits,
  cardFromBlock,
  cardHeight,
  cardLines,
  carriesEvidence,
  decisionCheckArgs,
  evidenceCard,
  evidenceRowLimit,
  evidenceRows,
  isOwnQuestion,
  matchPending,
  matchRated,
  pendingPacketPath,
  questionTexts,
} from '../../../../runtime/claude-plugin/mod/ask-evidence.ts';

const PENDING = [
  { id: 'D-01ABC', category: 'intake.write_back', question: 'Write the answer back?' },
  { id: 'D-01DEF', category: 'fix.proof_method', question: 'How should the fix be proven?' },
  { id: '../x', category: 'delivery.open_pr', question: 'Open a pull request?' },
];

function packet(rows: number): string {
  const findings = Array.from({ length: rows }, (_, index) => `finding ${index + 1}`);
  return JSON.stringify({
    id: 'D-01DEF',
    options: [
      { option_key: 'a', label: 'Failing test', evidence: { findings } },
      { option_key: 'b', label: 'Manual step', evidence: {} },
    ],
  });
}

describe('which questions carry evidence', () => {
  it('covers the four categories', () => {
    expect(EVIDENCE_CATEGORIES).toEqual([
      'fix.proof_method',
      'spec.expert_conflict',
      'delivery.open_pr',
      'intake.requirement',
    ]);
    expect(carriesEvidence('intake.write_back')).toBe(false);
  });

  it('matches a question by its text or the decision id', () => {
    expect(matchPending(['How should the fix be proven'], PENDING)?.id).toBe('D-01DEF');
    expect(matchPending(['  how should the FIX be   proven?  '], PENDING)?.id).toBe('D-01DEF');
    expect(matchPending(['Decide D-01DEF now'], PENDING)?.id).toBe('D-01DEF');
    expect(matchPending(['Write the answer back?'], PENDING)).toBeNull();
    expect(matchPending(['Open a pull request?'], PENDING)).toBeNull();
    expect(matchPending(['Something else'], PENDING)).toBeNull();
  });

  it("reads the question texts and tells paqad's own questions apart", () => {
    const questions = [{ question: 'Q1', header: 'Rule stop' }, { question: 7 }, null];
    expect(questionTexts(questions)).toEqual(['Q1']);
    expect(isOwnQuestion([{ question: 'Q', header: 'Rule stop' }])).toBe(true);
    expect(isOwnQuestion([{ question: 'Q', header: 'Reason' }])).toBe(true);
    expect(isOwnQuestion([{ question: 'Q', header: 'Proof' }])).toBe(false);
    expect(isOwnQuestion([{ question: 'Q' }])).toBe(false);
    expect(isOwnQuestion([])).toBe(false);
  });

  it('reads the packet only from the pending folder under a safe id', () => {
    expect(pendingPacketPath('/work', 'D-01DEF')).toBe(
      '/work/.paqad/decisions/pending/D-01DEF.json',
    );
    expect(pendingPacketPath('/work', '../x')).toBeNull();
  });
});

describe('the evidence rows', () => {
  it('lists each option evidence item as one row', () => {
    const text = JSON.stringify({
      options: [
        {
          label: 'Reuse it',
          evidence: {
            file: 'src/a.ts',
            last_modified: '2026-10-01',
            callers: 3,
            similarity: 0.9,
            rule_match: 'RULE-13',
            evidence_partial: true,
            findings: ['QA: no test covers the empty file', 4, ''],
          },
        },
        { option_key: 'skip', evidence: { file: 'src/b.ts' } },
        { label: 'No evidence' },
        'odd',
      ],
    });
    expect(evidenceRows(text)).toEqual([
      'Reuse it: file src/a.ts',
      'Reuse it: last changed 2026-10-01',
      'Reuse it: 3 callers',
      'Reuse it: similarity 0.9',
      'Reuse it: rule RULE-13',
      'Reuse it: evidence is partial',
      'Reuse it: QA: no test covers the empty file',
      'skip: file src/b.ts',
    ]);
  });

  it('draws nothing for a missing, unreadable or empty packet', () => {
    expect(evidenceRows(null)).toEqual([]);
    expect(evidenceRows('{not json')).toEqual([]);
    expect(evidenceRows('[]')).toEqual([]);
    expect(evidenceRows(packet(0))).toEqual([]);
    expect(evidenceCard([], 12)).toEqual([]);
  });

  it('fits the card in 12 rows in the terminal and 48 elsewhere, the last a "+N more" line', () => {
    const rows = evidenceRows(packet(60));
    expect(rows).toHaveLength(60);
    expect(evidenceRowLimit('terminal')).toBe(TERMINAL_EVIDENCE_ROWS);
    expect(evidenceRowLimit('desktop')).toBe(OTHER_EVIDENCE_ROWS);
    const terminal = evidenceCard(rows, TERMINAL_EVIDENCE_ROWS).map((line) => line[0]!.text);
    expect(terminal).toHaveLength(12);
    expect(terminal[0]).toBe('Failing test: finding 1');
    expect(terminal.at(-1)).toBe('+49 more');
    const desktop = evidenceCard(rows, OTHER_EVIDENCE_ROWS).map((line) => line[0]!.text);
    expect(desktop).toHaveLength(48);
    expect(desktop.at(-1)).toBe('+13 more');
    expect(evidenceCard(rows.slice(0, 12), TERMINAL_EVIDENCE_ROWS)).toHaveLength(12);
    expect(evidenceCard(rows.slice(0, 3), TERMINAL_EVIDENCE_ROWS)).toHaveLength(3);
    expect(evidenceCard(rows, 0)).toHaveLength(2);
  });
});

describe('AC-12: the card above a rated question', () => {
  const rated = {
    id: 'D-01ABC',
    category: 'ux-pattern',
    question: 'Where should review results live?',
    at: '',
    file: '',
    lowest: 4,
    score_state: 'rated' as const,
    waits: null,
    readable: true,
  };
  const block = JSON.stringify({
    question: { card: ['paqad line', 'Scales: A 5/5 | B 2/5', 'Cost: A 4/5 | B 3/5'] },
  });

  it('matches only a rated waiting question by its text or id', () => {
    expect(matchRated(['Where should review results live?'], [rated])).toBe(rated);
    expect(matchRated(['Other?'], [rated])).toBeNull();
    expect(
      matchRated(['Where should review results live?'], [{ ...rated, score_state: 'unrated' }]),
    ).toBeNull();
  });

  it('reads the card lines from the printed block and nothing from a block without one', () => {
    expect(cardFromBlock(block)).toEqual([
      'paqad line',
      'Scales: A 5/5 | B 2/5',
      'Cost: A 4/5 | B 3/5',
    ]);
    expect(cardFromBlock('{"id":"D-1"}')).toBeNull();
    expect(cardFromBlock('not json')).toBeNull();
    expect(cardFromBlock(JSON.stringify({ question: { card: ['only the line'] } }))).toBeNull();
  });

  it('drops the card when the room under 12 rows (terminal) or 48 rows (Desktop) is too small', () => {
    const card = cardFromBlock(block)!;
    expect(cardHeight(card)).toBe(4);
    expect(cardFits(card, 'terminal', 0)).toBe(true);
    expect(cardFits(card, 'terminal', 8)).toBe(true);
    expect(cardFits(card, 'terminal', 9)).toBe(false);
    expect(cardFits(card, 'desktop', 44)).toBe(true);
    expect(cardFits(card, 'desktop', 45)).toBe(false);
  });

  it('asks the script for the block and builds no card of its own', () => {
    expect(decisionCheckArgs('/p/paqad-ai', 'D-1', '/work')).toEqual([
      '/p/paqad-ai',
      'decision',
      'check',
      'D-1',
      '--project-root',
      '/work',
    ]);
    expect(cardLines(['head', 'row'])).toEqual([[{ text: 'head', dim: true }], [{ text: 'row' }]]);
  });
});
