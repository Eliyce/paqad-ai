import { activeChangeKey } from '@/feature-evidence/stage-ledger.js';
import {
  explicitSessionHint,
  readLedgerSessionId,
  resolveHookSession,
  type HookSessionPayload,
} from '@/rag-ledger/session.js';
import {
  appendSessionEvent,
  currentOrdinal,
  openSessionDoc,
  readSessionDoc,
} from '@/session-ledger/ledger.js';
import { isSafeSessionId } from '@/stage-isolation/stage-settings.js';

export const RATING_AGENT_DOC_TYPE = 'paqad.rating-agent';

export type RatingAgentKind = 'assessor' | 'improver' | 'adjudicator' | 'choice-finder';

export interface RatingAgentStart {
  kind: RatingAgentKind;
  agentId: string;
  payload?: HookSessionPayload;
}

function isSafeSession(id: unknown): id is string {
  return typeof id === 'string' && isSafeSessionId(id);
}

export function recordRatingAgentStart(projectRoot: string, start: RatingAgentStart): void {
  const resolved = resolveHookSession(projectRoot, start.payload);
  const sessions = new Set([resolved, start.payload?.session_id].filter(isSafeSession));
  for (const session of sessions) {
    const ordinal =
      currentOrdinal(projectRoot, RATING_AGENT_DOC_TYPE, session) ||
      openSessionDoc(projectRoot, RATING_AGENT_DOC_TYPE, session).ordinal;
    appendSessionEvent(projectRoot, RATING_AGENT_DOC_TYPE, session, ordinal, {
      kind: 'start',
      agent_kind: start.kind,
      agent_id: start.agentId,
      change: activeChangeKey(projectRoot, session),
    });
  }
}

export function unsavedFinderRuns(projectRoot: string, change: string, since: string): number {
  const session = explicitSessionHint()?.trim() || readLedgerSessionId(projectRoot);
  if (!isSafeSession(session)) return 0;
  return readSessionDoc(projectRoot, RATING_AGENT_DOC_TYPE, session).filter(
    (row) =>
      row.agent_kind === 'choice-finder' &&
      row.change === change &&
      String(row.recorded_at ?? row.ts) > since,
  ).length;
}

export function assertNotChoiceFinder(projectRoot: string, action: string): void {
  if (provenAgentId(projectRoot, 'choice-finder') !== undefined) {
    throw new Error(
      `The choice finder cannot ${action}. It hands its result to paqad-ai spec choices record.`,
    );
  }
}

export function provenAgentId(projectRoot: string, kind: RatingAgentKind): string | undefined {
  const claimed = process.env.SE_AGENT_ID?.trim();
  const session = explicitSessionHint()?.trim() || readLedgerSessionId(projectRoot);
  if (!claimed || !isSafeSession(session)) return undefined;
  const started = readSessionDoc(projectRoot, RATING_AGENT_DOC_TYPE, session).some(
    (row) => row.agent_kind === kind && row.agent_id === claimed,
  );
  return started ? claimed : undefined;
}
