import { currentFeature, readFeatureStageUnit } from '@/feature-evidence/stage-ledger.js';
import { RUNNING_STAGE_RECENT_MS, liveStageAgents } from '@/stage-evidence/stage-agent-holds.js';

export function stageAgentLiveInSession(
  projectRoot: string,
  env: NodeJS.ProcessEnv = process.env,
  now: () => number = Date.now,
): boolean {
  const session = (env.SE_SESSION ?? env.CLAUDE_SESSION_ID)?.trim();
  if (!session) return false;
  try {
    const dirName = currentFeature(projectRoot, session);
    if (dirName === null) return false;
    return liveStageAgents(readFeatureStageUnit(projectRoot, dirName)).some(
      (agent) =>
        agent.sessionId === session &&
        now() - Date.parse(agent.startedAt) < RUNNING_STAGE_RECENT_MS,
    );
  } catch {
    return false;
  }
}
