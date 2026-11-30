export const HEARTBEAT_SCHEMA = 'paqad.heartbeat/1';

type Beat = Record<string, unknown>;

function earlier(text: string | null): Beat {
  if (text === null) return {};
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Beat)
      : {};
  } catch {
    return {};
  }
}

export function heartbeatText(previous: string | null, sessionId: string, now: number): string {
  const kept = earlier(previous);
  const sameSession = kept.session_id === undefined || kept.session_id === sessionId;
  const beat: Beat = {
    ...(sameSession ? kept : {}),
    schema: HEARTBEAT_SCHEMA,
    session_id: sessionId,
    written_at: new Date(now).toISOString(),
  };
  return `${JSON.stringify(beat)}\n`;
}
