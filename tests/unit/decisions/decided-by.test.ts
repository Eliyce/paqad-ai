import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  AI_RESPONDER,
  aiAnswerReusable,
  resolverIdentity,
  reviewStateOf,
} from '@/decisions/decided-by.js';
import { createPendingDecision, resolvePendingDecision } from '@/decisions/authoring.js';
import { markQuestionNotRated } from '@/decisions/scoring/score-check.js';
import { findEarlierQuestions } from '@/decisions/earlier-answers.js';
import { humanResponseFor, readAnyDecisionPacket } from '@/decisions/packet-shape.js';
import { findDecisionPrecedents } from '@/planning/decision-precedents.js';
import { answerReusable } from '@/planning/decision-store.js';
import { mintExpertConflictDecisions } from '@/spec-pipeline/experts/conflicts.js';

const QUESTION = 'Should exports include archived orders in the nightly file?';
const OPTIONS = [
  { option_key: 'include', label: 'Include archived orders' },
  { option_key: 'exclude', label: 'Exclude archived orders' },
];

describe('AC-24 who answered is recorded', () => {
  let projectRoot: string;

  beforeEach(() => {
    projectRoot = mkdtempSync(join(tmpdir(), 'paqad-decided-by-'));
  });

  afterEach(() => {
    rmSync(projectRoot, { recursive: true, force: true });
  });

  function open(): string {
    return createPendingDecision(projectRoot, {
      category: 'intake.requirement',
      title: QUESTION,
      context: 'It changes which rows appear in the file.',
      options: OPTIONS,
    }).id;
  }

  function stored(path: string): Record<string, unknown> {
    return JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
  }

  it('reads a stage agent or PAQAD_DECIDED_BY=ai as AI and everyone else as a person', () => {
    expect(resolverIdentity({})).toEqual({ kind: 'human' });
    expect(resolverIdentity({ PAQAD_DECIDED_BY: 'human' })).toEqual({ kind: 'human' });
    expect(resolverIdentity({ SE_AGENT_ID: 'abc' }).kind).toBe('ai');
    expect(resolverIdentity({ SE_AGENT_ID: 'abc', PAQAD_DECIDED_BY: 'human' }).kind).toBe('ai');
    const flagged = resolverIdentity({
      PAQAD_DECIDED_BY: 'ai',
      PAQAD_DECIDED_AGENT: 'paqad-chief',
      PAQAD_DECIDED_MODEL: 'opus',
    });
    expect(flagged).toEqual({ kind: 'ai', agent: 'paqad-chief', model: 'opus' });
  });

  it('never writes human for an AI answer, even when asked to', () => {
    const ai = { kind: 'ai' as const, agent: 'paqad-chief' };
    expect(humanResponseFor('include', undefined, undefined, undefined, ai).responded_by).toBe(
      AI_RESPONDER,
    );
    expect(humanResponseFor('include', undefined, undefined, 'human', ai).responded_by).toBe(
      AI_RESPONDER,
    );
    expect(humanResponseFor('include', undefined, undefined).responded_by).toBe('human');
  });

  it('records an AI resolve as AI, not reviewed, and a person resolve as a person', () => {
    const aiId = open();
    const ai = resolvePendingDecision(projectRoot, aiId, 'include', 'because', {
      decidedBy: { kind: 'ai', agent: 'stage-agent' },
    });
    const file = stored(ai.path);
    expect(file.decided_by).toEqual({ kind: 'ai', agent: 'stage-agent' });
    expect(file.review).toBe('not reviewed');
    expect((file.human_response as { responded_by: string }).responded_by).toBe(AI_RESPONDER);

    const humanId = open();
    const human = stored(
      resolvePendingDecision(projectRoot, humanId, 'exclude', '', {
        decidedBy: { kind: 'human' },
      }).path,
    );
    expect(human.decided_by).toEqual({ kind: 'human' });
    expect(human.review).toBeUndefined();
    expect((human.human_response as { responded_by: string }).responded_by).toBe('human');
  });

  it('opens an old packet with no decided_by and reads it as a person answer', () => {
    const { path } = resolvePendingDecision(projectRoot, open(), 'include', '', {
      decidedBy: { kind: 'human' },
    });
    const old = stored(path);
    delete old.decided_by;
    const packet = readAnyDecisionPacket(old);
    expect(packet?.human_response?.responded_by).toBe('human');
    expect(reviewStateOf(old)).toBeNull();
    expect(aiAnswerReusable(old)).toBe(true);
  });

  it('rejects a packet whose decided_by or review is malformed', () => {
    const { path } = resolvePendingDecision(projectRoot, open(), 'include', '', {
      decidedBy: { kind: 'human' },
    });
    const bad = { ...stored(path), decided_by: { kind: 'robot' } };
    expect(readAnyDecisionPacket(bad)).toBeNull();
    const badReview = { ...stored(path), review: 'maybe' };
    expect(readAnyDecisionPacket(badReview)).toBeNull();
  });

  it('keeps an unreviewed AI answer out of reuse in every reader until it is accepted', () => {
    const { path } = resolvePendingDecision(projectRoot, open(), 'include', 'fits', {
      decidedBy: { kind: 'ai', agent: 'stage-agent' },
    });
    const probe = { ...stored(path), category: 'intake.requirement' } as never;
    expect(answerReusable(projectRoot)(probe)).toBe(false);
    const query = { question: QUESTION, excludeId: 'D-NONE', category: 'intake.requirement' };
    expect(findEarlierQuestions(projectRoot, query)).toEqual([]);
    const packet = readAnyDecisionPacket(stored(path))!;
    expect(
      findDecisionPrecedents(projectRoot, {
        decision_id: 'D-NONE',
        category: packet.category,
        question: QUESTION,
        option_keys: ['include', 'exclude'],
      } as never),
    ).toEqual([]);

    writeFileSync(path, JSON.stringify({ ...stored(path), review: 'accepted' }));
    expect(answerReusable(projectRoot)({ ...stored(path) } as never)).toBe(true);
    expect(findEarlierQuestions(projectRoot, query)).toHaveLength(1);
  });

  it('keeps an unreviewed AI answer out of the expert conflict fork reuse', () => {
    const merged = {
      conflicts: [
        {
          target: 'Cache layer',
          claims: ['Add a cache', 'Skip the cache'],
          roles: ['performance', 'maintenance'],
        },
      ],
    } as never;
    const first = mintExpertConflictDecisions(projectRoot, merged, []);
    expect(first.minted).toHaveLength(1);
    const id = first.minted[0].id;
    markQuestionNotRated(projectRoot, id, 'left unrated by the test');
    const resolved = resolvePendingDecision(projectRoot, id, 'add-a-cache', 'ok', {
      decidedBy: { kind: 'ai', agent: 'stage-agent' },
    });
    const again = mintExpertConflictDecisions(projectRoot, merged, []);
    expect(again.autoResolved).toEqual([]);
    expect(again.minted).toHaveLength(1);

    const file = JSON.parse(readFileSync(resolved.path, 'utf8')) as Record<string, unknown>;
    writeFileSync(resolved.path, JSON.stringify({ ...file, review: 'accepted' }));
    const reused = mintExpertConflictDecisions(projectRoot, merged, []);
    expect(reused.autoResolved).toHaveLength(1);
  });
});
