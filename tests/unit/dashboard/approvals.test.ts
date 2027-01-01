import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { PATHS } from '@/core/constants/paths.js';
import { DECISION_REUSE_DOC_TYPE } from '@/decision-reuse/index.js';
import { resolveSessionId } from '@/rag-ledger/session.js';
import { readSessionDoc } from '@/session-ledger/ledger.js';
import {
  acceptModuleProposal,
  ApprovalConflictError,
  ApprovalNotFoundError,
  buildApprovalsFeed,
  rejectModuleProposal,
  resolvePauseDecision,
} from '@/dashboard/approvals.js';
import { readDecision, writeDecision } from '@/module-decisions/store.js';
import type { ModuleDecision } from '@/module-decisions/schema.js';
import { currentDisplayName } from '@/bundle/current.js';
import { scoreOption } from '@/decisions/scoring/score.js';
import { DecisionStore } from '@/planning/decision-store.js';
import type { DecisionPacket } from '@/planning/decision-packet.js';

const WID = 'D-01J000000000000000000000A1';
const WID2 = 'D-01J000000000000000000000A2';
const WID3 = 'D-01J000000000000000000000A3';

function makePacket(overrides: Partial<DecisionPacket> = {}): DecisionPacket {
  return {
    decision_id: WID,
    fingerprint: 'sha256:test',
    category: 'component-reuse',
    question: 'Use the Button we have?',
    context: 'We are adding a dashboard action.',
    options: [
      {
        option_key: 'reuse-button',
        label: 'Reuse Button',
        one_line_preview: 'If you pick this, we will update src/components/Button.tsx.',
        trade_off: 'You give up: a fresh design.',
        evidence: { file: 'src/components/Button.tsx', callers: 3, similarity: 0.9 },
      },
      {
        option_key: 'make-new',
        label: 'Make new Button',
        one_line_preview: 'If you pick this, we will create src/components/ButtonV2.tsx.',
        trade_off: 'You give up: one shared place.',
        evidence: { file: 'src/components/ButtonV2.tsx', evidence_partial: true },
      },
    ],
    confidence: 0.72,
    requested_by: 'codex-cli',
    task_session_id: 'session-1',
    created_at: '2026-04-27T12:00:00Z',
    status: 'pending',
    ttl_until: '2099-12-31T12:00:00Z',
    invalidation_watch: [],
    ...overrides,
  };
}

function makeProposal(over: Partial<ModuleDecision> = {}): ModuleDecision {
  return {
    id: 'MD-0001',
    state: 'proposed',
    proposed_slug: 'payments',
    proposed_name: 'Payments',
    proposed_layer: null,
    proposed_features: [],
    source_of_decision: {
      type: 'pasted-ticket',
      prompt_excerpt: 'add a payments adapter',
      detected_at: '2026-05-28T00:00:00.000Z',
    },
    confidence: 'medium',
    reasoning: 'Prompt names a module that is not on the map.',
    disposition: { collision_with: null, alternatives_offered: [] },
    created_at: '2026-05-28T00:00:00.000Z',
    updated_at: '2026-05-28T00:00:00.000Z',
    expires_at: '2099-12-31T00:00:00.000Z',
    approved_by: null,
    applied_to_map_at: null,
    applied_to_map_commit: null,
    events_log_ref: null,
    ...over,
  };
}

import { allLenses } from './../decisions/scoring/fixtures.js';

function ratedPacket(overrides: Partial<DecisionPacket> = {}): DecisionPacket {
  const strong = scoreOption(allLenses(), 'yes');
  const weak = scoreOption(
    allLenses({ 5: { answers: ['no', 'no', 'yes', 'yes', 'yes'], short: 'Adds a model call' } }),
    'yes',
  );
  return makePacket({
    recommendation: 'reuse-button',
    recommendation_reason: 'It rates highest.',
    scores: { 'reuse-button': strong, 'make-new': weak },
    ...overrides,
  });
}

describe('dashboard approvals', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'paqad-approvals-'));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  describe('buildApprovalsFeed', () => {
    it('returns an empty feed on a project with no decisions', () => {
      const feed = buildApprovalsFeed(root);
      expect(feed.pauses).toEqual([]);
      expect(feed.proposals).toEqual([]);
      expect(feed.pendingCount).toBe(0);
    });

    it('unifies pending pauses and proposed module decisions, newest first', () => {
      const store = new DecisionStore(root);
      store.initialize();
      store.writePending(makePacket({ decision_id: WID, created_at: '2026-04-27T12:00:00Z' }));
      store.writePending(
        makePacket({
          decision_id: WID2,
          fingerprint: 'sha256:test-2',
          task_session_id: 'session-2',
          created_at: '2026-04-28T12:00:00Z',
        }),
      );
      writeDecision(root, makeProposal());

      const feed = buildApprovalsFeed(root);
      expect(feed.pauses.map((p) => p.id)).toEqual([WID2, WID]);
      expect(feed.pauses[0]).toMatchObject({
        kind: 'pause',
        category: 'component-reuse',
        question: 'Use the Button we have?',
        recommendation: null,
        requested_by: 'codex-cli',
      });
      expect(feed.pauses[0].options[0]).toMatchObject({
        option_key: 'reuse-button',
        label: 'Reuse Button',
        one_line_preview: 'If you pick this, we will update src/components/Button.tsx.',
        trade_off: 'You give up: a fresh design.',
      });
      expect(feed.proposals).toHaveLength(1);
      expect(feed.proposals[0]).toMatchObject({
        kind: 'module-proposal',
        id: 'MD-0001',
        proposed_slug: 'payments',
        confidence: 'medium',
        prompt_excerpt: 'add a payments adapter',
      });
      expect(feed.pendingCount).toBe(3);
    });

    it('skips corrupt pause packets and expired proposals', () => {
      const store = new DecisionStore(root);
      store.initialize();
      store.writePending(makePacket());
      writeFileSync(join(root, PATHS.DECISIONS_PENDING_DIR, 'D-9.json'), '{not json');
      writeDecision(root, makeProposal({ expires_at: '2020-01-01T00:00:00.000Z' }));

      const feed = buildApprovalsFeed(root);
      expect(feed.pauses.map((p) => p.id)).toEqual([WID]);
      expect(feed.proposals).toEqual([]);
      expect(feed.pendingCount).toBe(1);
    });
  });

  describe('the stars on the Approvals screen', () => {
    it('shows stars, the weakest point, the comparison and Recommended by on the first option', () => {
      const store = new DecisionStore(root);
      store.initialize();
      store.writePending(ratedPacket());
      const [item] = buildApprovalsFeed(root).pauses;
      expect(item?.rated).toBe(true);
      const byKey = Object.fromEntries(
        (item?.options ?? []).map((option) => [option.option_key, option]),
      );
      expect(byKey['reuse-button']).toMatchObject({
        stars: 5,
        recommended_by: `Recommended by ${currentDisplayName()}`,
        note: null,
      });
      expect(byKey['make-new']).toMatchObject({
        stars: 3,
        weakest: 'Adds a model call',
        recommended_by: null,
        note: 'Below the bar',
      });
      expect(item?.options[0]?.option_key).toBe('reuse-button');
      expect(item?.compare).toHaveLength(1);
      expect(item?.compare[0]?.cells.map((cell) => cell.score)).toEqual([5, 3]);
      expect(item?.bar_note).toBeNull();
    });

    it('says best of these and never Recommended by when the best option is below the bar after three retries', () => {
      const weak = scoreOption(
        allLenses({ 5: { answers: ['no', 'no', 'yes', 'yes', 'yes'] } }),
        'yes',
      );
      const store = new DecisionStore(root);
      store.initialize();
      store.writePending(
        ratedPacket({
          scores: { 'reuse-button': weak, 'make-new': weak },
          retries: { count: 3, rounds: [], replaced: [] },
        }),
      );
      const [item] = buildApprovalsFeed(root).pauses;
      expect(item?.bar_note).toBe('Below the bar, best of these');
      expect(item?.options.every((option) => option.recommended_by === null)).toBe(true);
      expect(item?.options.find((option) => option.option_key === 'reuse-button')?.note).toBe(
        'Below the bar, best of these',
      );
    });

    it('lists an option with no score after the rated ones, and falls back to the reason when no short line exists', () => {
      const packet = ratedPacket();
      delete packet.scores!['make-new'];
      packet.scores!['reuse-button']!.lenses = packet.scores!['reuse-button']!.lenses.map(
        (entry) =>
          entry.lens === 5
            ? { ...entry, score: 3, answers: ['no', 'no', 'yes', 'yes', 'yes'], short: undefined }
            : entry,
      );
      packet.scores!['reuse-button']!.stars = 3;
      const store = new DecisionStore(root);
      store.initialize();
      store.writePending(packet);
      const [item] = buildApprovalsFeed(root).pauses;
      expect(item?.options.map((option) => option.option_key)).toEqual([
        'reuse-button',
        'make-new',
      ]);
      expect(item?.options[0]?.weakest).toBe('Lens 5 holds.');
      expect(item?.options[1]).toMatchObject({ stars: null, weakest: null, note: null });
      expect(item?.compare).toEqual([]);
    });

    it('says only below the bar, with no best-of words, while retries are left', () => {
      const weak = scoreOption(
        allLenses({ 5: { answers: ['no', 'no', 'yes', 'yes', 'yes'] } }),
        'yes',
      );
      const store = new DecisionStore(root);
      store.initialize();
      store.writePending(ratedPacket({ scores: { 'reuse-button': weak, 'make-new': weak } }));
      const [item] = buildApprovalsFeed(root).pauses;
      expect(item?.bar_note).toBe('Below the bar');
      expect(item?.options.find((option) => option.option_key === 'make-new')?.note).toBe(
        'Below the bar',
      );
      expect(item?.options[0]?.weakest).toBe('Leaves more to look after');
    });

    it('treats a packet with no scores as unrated, with no comparison', () => {
      const store = new DecisionStore(root);
      store.initialize();
      store.writePending(makePacket());
      const [item] = buildApprovalsFeed(root).pauses;
      expect(item).toMatchObject({ rated: false, retries: 0, bar_note: null, compare: [] });
      expect(item?.options[0]).toMatchObject({ stars: null, weakest: null });
    });

    it('AC-17 gives no stars to a stored score that does not match its answers', () => {
      const packet = ratedPacket();
      packet.scores!['reuse-button']!.stars = 4;
      packet.scores!['make-new']!.stars = 5;
      const store = new DecisionStore(root);
      store.initialize();
      store.writePending(packet);
      const [item] = buildApprovalsFeed(root).pauses;
      expect(item?.options.every((option) => option.stars === null)).toBe(true);
      expect(
        item?.options.some((option) => option.note === 'Score does not match its answers'),
      ).toBe(true);
      expect(item?.compare).toEqual([]);
    });

    it('passes an option name and a reason through as plain text for the view to escape', () => {
      const store = new DecisionStore(root);
      store.initialize();
      const packet = ratedPacket();
      packet.options[0]!.label = 'Use <img src=x onerror=alert(1)>';
      packet.scores!['make-new']!.lenses[4]!.short = '<script>bad()</script>';
      store.writePending(packet);
      const [item] = buildApprovalsFeed(root).pauses;
      expect(item?.options.map((option) => option.label)).toContain(
        'Use <img src=x onerror=alert(1)>',
      );
      expect(item?.options.map((option) => option.weakest)).toContain('<script>bad()</script>');
    });

    it('draws every option as React text, with no raw html', () => {
      const view = readFileSync(
        join(process.cwd(), 'graph-ui/src/views/ApprovalsView.tsx'),
        'utf8',
      );
      expect(view).not.toContain('dangerouslySetInnerHTML');
      expect(view).not.toMatch(/innerHTML/);
    });

    it('an answer from the screen is a person and the first recorded answer wins', () => {
      const store = new DecisionStore(root);
      store.initialize();
      store.writePending(ratedPacket());
      const first = resolvePauseDecision(root, { decisionId: WID, chosenOptionKey: 'make-new' });
      expect(first.decided_by).toBe('human');
      const resolved = store.readResolved(WID) as DecisionPacket & {
        decided_by?: { kind: string };
      };
      expect(resolved.decided_by?.kind).not.toBe('ai');
      expect(resolved.human_response?.responded_by).toBe('dashboard');
      expect(() =>
        resolvePauseDecision(root, { decisionId: WID, chosenOptionKey: 'reuse-button' }),
      ).toThrow(ApprovalConflictError);
      expect(store.readResolved(WID)?.human_response?.chosen_option_key).toBe('make-new');
    });
  });

  describe('resolvePauseDecision', () => {
    it('AC-20 a suggested packet answered here writes accepted or changed', () => {
      const store = new DecisionStore(root);
      const suggestion = {
        earlier_id: WID2,
        option_key: 'reuse-button',
        reason: 'Same button',
        at: '2026-06-01T00:00:00.000Z',
      };
      store.writePending(
        makePacket({
          earlier_check: { status: 'done', candidates: [WID2] },
          suggestion,
          recommendation: 'reuse-button',
          recommendation_reason: 'Same button',
        }),
      );
      resolvePauseDecision(root, { decisionId: WID, chosenOptionKey: 'reuse-button' });
      store.writePending(
        makePacket({
          decision_id: WID3,
          task_session_id: 'other-task',
          question: 'Keep the shared table layout?',
          earlier_check: { status: 'done', candidates: [WID2] },
          suggestion,
          recommendation: 'reuse-button',
          recommendation_reason: 'Same button',
        }),
      );
      resolvePauseDecision(root, { decisionId: WID3, chosenOptionKey: 'make-new' });
      const rows = readSessionDoc(root, DECISION_REUSE_DOC_TYPE, resolveSessionId(root)).filter(
        (row) => row.kind === 'suggestion',
      );
      expect(rows.map((row) => [row.for_decision, row.outcome, row.decision_id])).toEqual([
        [WID, 'accepted', WID2],
        [WID3, 'changed', WID2],
      ]);
    });

    it('AC-20 a required packet with no suggestion resolves and writes no row', () => {
      new DecisionStore(root).writePending(
        makePacket({ earlier_check: { status: 'required', candidates: [WID2] } }),
      );
      resolvePauseDecision(root, { decisionId: WID, chosenOptionKey: 'make-new' });
      const rows = readSessionDoc(root, DECISION_REUSE_DOC_TYPE, resolveSessionId(root)).filter(
        (row) => row.kind === 'suggestion',
      );
      expect(rows).toEqual([]);
    });

    it('AC-7 resolves a packet whose earlier check is still required', () => {
      const store = new DecisionStore(root);
      store.writePending(makePacket({ earlier_check: { status: 'required', candidates: [WID2] } }));
      expect(store.readPending(WID)?.earlier_check?.status).toBe('required');
      expect(
        resolvePauseDecision(root, { decisionId: WID, chosenOptionKey: 'make-new' }).status,
      ).toBe('resolved');
      expect(store.readResolved(WID)?.earlier_check?.status).toBe('required');
    });

    it('resolves through the agent store and audits the dashboard actor', () => {
      const store = new DecisionStore(root);
      store.initialize();
      store.writePending(makePacket());

      const result = resolvePauseDecision(root, {
        decisionId: WID,
        chosenOptionKey: 'reuse-button',
        note: 'looks right',
      });

      expect(result).toEqual({
        id: WID,
        status: 'resolved',
        chosen_option_key: 'reuse-button',
        decided_by: 'human',
      });
      expect(store.readPending(WID)).toBeNull();
      const resolved = store.readResolved(WID);
      expect(resolved?.status).toBe('resolved');
      expect(resolved?.human_response).toMatchObject({
        chosen_option_key: 'reuse-button',
        intent: 'explicit',
        responded_by: 'dashboard',
        note: 'looks right',
      });
      const audit = readFileSync(join(root, PATHS.AUDIT_LOG), 'utf8');
      expect(audit).toMatch(/dashboard-decision-resolved/);
      expect(audit).toMatch(/actor="dashboard"/);
      expect(audit).toMatch(new RegExp(`decision_id="${WID}"`));
    });

    it('throws ApprovalNotFoundError for an unknown id', () => {
      new DecisionStore(root).initialize();
      expect(() =>
        resolvePauseDecision(root, { decisionId: 'D-404', chosenOptionKey: 'reuse-button' }),
      ).toThrow(ApprovalNotFoundError);
    });

    it('throws ApprovalConflictError for an option the packet does not offer', () => {
      const store = new DecisionStore(root);
      store.initialize();
      store.writePending(makePacket());
      expect(() =>
        resolvePauseDecision(root, { decisionId: WID, chosenOptionKey: 'nope' }),
      ).toThrow(ApprovalConflictError);
      expect(store.readPending(WID)).not.toBeNull();
    });

    it('throws ApprovalConflictError when the pending packet is corrupt', () => {
      const store = new DecisionStore(root);
      store.initialize();
      writeFileSync(join(root, PATHS.DECISIONS_PENDING_DIR, 'D-1.json'), '{"decision_id":"D-1"}');
      expect(() =>
        resolvePauseDecision(root, { decisionId: 'D-1', chosenOptionKey: 'reuse-button' }),
      ).toThrow(ApprovalConflictError);
    });
  });

  describe('module proposal transitions', () => {
    it('accepts a proposed decision, records the actor, and appends the map event', () => {
      writeDecision(root, makeProposal());

      const result = acceptModuleProposal(root, 'MD-0001');

      expect(result).toEqual({ id: 'MD-0001', state: 'accepted', proposed_slug: 'payments' });
      const updated = readDecision(root, 'MD-0001');
      expect(updated?.state).toBe('accepted');
      expect(updated?.approved_by).toBe('dashboard');
      const events = readFileSync(join(root, PATHS.MODULE_MAP_EVENTS_LOG), 'utf8');
      expect(events).toMatch(/"type":"module.declared"/);
      expect(events).toMatch(/"via":"MD-0001"/);
      const audit = readFileSync(join(root, PATHS.AUDIT_LOG), 'utf8');
      expect(audit).toMatch(/dashboard-module-proposal-accepted/);
    });

    it('rejects a proposed decision without claiming approval', () => {
      writeDecision(root, makeProposal());

      const result = rejectModuleProposal(root, 'MD-0001');

      expect(result.state).toBe('rejected');
      const updated = readDecision(root, 'MD-0001');
      expect(updated?.state).toBe('rejected');
      expect(updated?.approved_by).toBeNull();
      const events = readFileSync(join(root, PATHS.MODULE_MAP_EVENTS_LOG), 'utf8');
      expect(events).toMatch(/"type":"module.decision.rejected"/);
    });

    it('throws ApprovalNotFoundError for a missing proposal', () => {
      expect(() => acceptModuleProposal(root, 'MD-9999')).toThrow(ApprovalNotFoundError);
    });

    it('throws ApprovalConflictError on an illegal state transition', () => {
      writeDecision(root, makeProposal({ state: 'rejected' }));
      expect(() => acceptModuleProposal(root, 'MD-0001')).toThrow(ApprovalConflictError);
      expect(existsSync(join(root, PATHS.MODULE_MAP_EVENTS_LOG))).toBe(false);
    });
  });
});
