import { beforeEach, describe, expect, it, vi } from 'vitest';

import { stageAgentLiveInSession } from '@/decisions/agent-context.js';
import { resolverIdentity } from '@/decisions/decided-by.js';

const state = vi.hoisted(() => ({
  rows: [] as Record<string, unknown>[],
  feature: 'feat' as string | null,
}));

vi.mock('@/feature-evidence/stage-ledger.js', () => ({
  currentFeature: () => state.feature,
  readFeatureStageUnit: () => state.rows,
}));

const NOW = Date.parse('2026-12-30T12:00:00Z');

function startedRow(session: string, at: string): Record<string, unknown> {
  return {
    kind: 'stage-agent',
    event_status: 'started',
    stage: 'development',
    agent: 'paqad-development',
    agent_id: 'agent-1',
    session_id: session,
    recorded_at: at,
    content_hash: 'h1',
  };
}

describe('FR-96 a call from a stage agent is never recorded as a person', () => {
  beforeEach(() => {
    state.rows = [];
    state.feature = 'feat';
  });

  it('sees a live stage agent of this session even when SE_AGENT_ID was not exported', () => {
    state.rows = [startedRow('s1', '2026-12-30T11:55:00Z')];
    expect(stageAgentLiveInSession('/x', { SE_SESSION: 's1' }, () => NOW)).toBe(true);
    expect(resolverIdentity({ SE_SESSION: 's1' }, true)).toEqual({
      kind: 'ai',
      agent: 'unproven',
    });
  });

  it('keeps a plain person answer human when no stage agent is live', () => {
    expect(stageAgentLiveInSession('/x', { SE_SESSION: 's1' }, () => NOW)).toBe(false);
    state.rows = [startedRow('other', '2026-12-30T11:55:00Z')];
    expect(stageAgentLiveInSession('/x', { SE_SESSION: 's1' }, () => NOW)).toBe(false);
    state.rows = [startedRow('s1', '2026-12-30T09:00:00Z')];
    expect(stageAgentLiveInSession('/x', { SE_SESSION: 's1' }, () => NOW)).toBe(false);
    expect(stageAgentLiveInSession('/x', {}, () => NOW)).toBe(false);
    state.feature = null;
    expect(stageAgentLiveInSession('/x', { SE_SESSION: 's1' }, () => NOW)).toBe(false);
    expect(resolverIdentity({}, false)).toEqual({ kind: 'human' });
  });

  it('reads a workstream slice as an agent context too', () => {
    expect(resolverIdentity({ SE_WORKSTREAM: 'w1' })).toEqual({ kind: 'ai', agent: 'unproven' });
    expect(resolverIdentity({ SE_WORKSTREAM: 'w1', SE_AGENT_ID: 'a' }).agent).toBe('stage-agent');
  });
});
