import { Command } from 'commander';

import { resumeFeatureByRef } from '@/feature-evidence/stage-ledger.js';
import { refreshHudSnapshot } from '@/hud/refresh.js';
import { resolveSessionId } from '@/rag-ledger/session.js';
import { CONTINUE_PROMPT, continueLane, stageWords } from '@/stage-evidence/usage-stop.js';
import { currentDisplayName } from '@/bundle/current.js';

interface ResumeOptions {
  projectRoot: string;
  session?: string;
  feature?: string;
  continue?: boolean;
  json?: boolean;
}

function runContinue(
  root: string,
  sessionId: string,
  feature: string | undefined,
  json: boolean,
): void {
  const person = process.stdout.isTTY === true;
  const outcome = continueLane(root, { sessionId, source: 'command', feature, stash: person });
  if (outcome.status === 'no-change') process.exitCode = 1;
  if (outcome.status === 'continued') refreshHudSnapshot(root, sessionId, 'cli:resume');
  if (json) {
    console.log(JSON.stringify({ ...outcome, context: undefined }));
    return;
  }
  for (const line of outcome.lines) console.log(line);
  if (outcome.status === 'continued') {
    console.log(
      person
        ? `Send any prompt in your AI tool, such as "${CONTINUE_PROMPT}", and it runs ${stageWords(outcome.stage!)} again; paqad starts no agent itself.`
        : `Run the ${stageWords(outcome.stage!)} stage again now.`,
    );
  }
}

export function createResumeCommand(): Command {
  return new Command('resume')
    .description(
      'Reactivate a paused feature-development change by ref, or continue a lane a stop interrupted (--continue)',
    )
    .option('--feature <ref>', 'The paused feature to resume (ULID, issue, slug, or dir name)')
    .option(
      '--continue',
      'Restart the interrupted stage on the working tree as it is; finished stages are not run again',
    )
    .option('--json', 'With --continue, print the result as JSON only')
    .option('--project-root <path>', 'Project root', process.cwd())
    .option(
      '--session <id>',
      'Session id to resume under (defaults to SE_SESSION / CLAUDE_SESSION_ID, then the shared ledger-session cache)',
    )
    .action((options: ResumeOptions) => {
      const root = options.projectRoot;
      const sessionId = resolveSessionId(
        root,
        options.session ?? process.env.SE_SESSION ?? process.env.CLAUDE_SESSION_ID ?? null,
      );
      if (options.continue) {
        runContinue(root, sessionId, options.feature, options.json === true);
        return;
      }
      if (!options.feature) {
        console.error(
          'resume needs --feature <ref>, or --continue to continue an interrupted lane.',
        );
        process.exitCode = 1;
        return;
      }
      const resumed = resumeFeatureByRef(root, sessionId, options.feature);
      if (!resumed) {
        console.error(
          `could not resume "${options.feature}" — no recorded change matches that ref.`,
        );
        process.exitCode = 1;
        return;
      }
      console.log(`**▸ ${currentDisplayName()}** · resumed ${resumed}`);
      console.log(JSON.stringify({ resumed: true, feature: resumed }));
    });
}
