import { readFileSync, rmSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';

import { Command } from 'commander';

import { explicitSessionHint, resolveSessionId } from '@/rag-ledger/session.js';
import { currentFeature } from '@/feature-evidence/stage-ledger.js';
import { assertNotChoiceFinder } from '@/decisions/rating-agents.js';
import { askChoice, askForm } from '@/spec/asked-lines.js';
import { askLostChoices, recoverAnswers, withSpecLock } from '@/spec/answer-lines.js';
import { choicesBrief, recordChoices } from '@/spec/choice-search.js';
import { normalizeArtifactPath } from '@/stage-evidence/artifact-path.js';

const WORKING_FILES_DIR = '.paqad/tmp';

interface ChoicesOptions {
  projectRoot: string;
  session?: string;
}

function run(options: ChoicesOptions, action: (dirName: string) => unknown): void {
  const session = resolveSessionId(options.projectRoot, explicitSessionHint(options.session));
  const dirName = currentFeature(options.projectRoot, session);
  try {
    recoverAnswers(options.projectRoot);
    if (dirName === null) {
      throw new Error('No active change. Run `paqad-ai stage start planning` first.');
    }
    const result = withSpecLock(options.projectRoot, () => action(dirName));
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 1;
  }
}

function removeWorkingCopy(projectRoot: string, resultFile: string): void {
  const inside = relative(resolve(join(projectRoot, WORKING_FILES_DIR)), resolve(resultFile));
  if (!inside.startsWith('..') && !isAbsolute(inside)) rmSync(resultFile, { force: true });
}

function readJson(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    throw new Error(`could not read "${file}" as JSON`);
  }
}

export function createSpecChoicesCommand(): Command {
  const command = new Command('choices').description(
    'Search the spec for choices that nobody decided, before the freeze',
  );
  const projectRoot = ['--project-root <path>', 'Project root', process.cwd()] as const;
  const session = ['--session <id>', 'Session id (defaults to SE_SESSION)'] as const;

  command
    .command('brief')
    .description('Print what the choice finder reads: the request, the spec and its choices')
    .argument('[spec-file]', 'Path to the spec (defaults to the one searched before)')
    .option(...projectRoot)
    .option(...session)
    .action((specFile: string | undefined, options: ChoicesOptions) => {
      run(options, (dirName) => {
        const again = askLostChoices(options.projectRoot, dirName);
        return again.length > 0
          ? { asked_again: again }
          : choicesBrief(
              options.projectRoot,
              dirName,
              specFile && normalizeArtifactPath(options.projectRoot, specFile),
            );
      });
    });

  command
    .command('record')
    .description('Save one search result and open a question for each found choice')
    .argument('<result-file>', 'The JSON file the choice finder wrote')
    .option(...projectRoot)
    .option(...session)
    .action((resultFile: string, options: ChoicesOptions) => {
      run(options, (dirName) => {
        const recorded = recordChoices(options.projectRoot, dirName, readJson(resultFile));
        removeWorkingCopy(options.projectRoot, resultFile);
        return recorded;
      });
    });

  command
    .command('ask')
    .description('Ask about one spec line or choice; the answer settles it with no new search')
    .argument(
      '[question-file]',
      'The JSON file with the question; leave it out to see what to write',
    )
    .option(...projectRoot)
    .option(...session)
    .action((questionFile: string | undefined, options: ChoicesOptions) => {
      run(options, (dirName) => {
        assertNotChoiceFinder(options.projectRoot, 'ask its own question');
        if (questionFile === undefined) return askForm(options.projectRoot, dirName);
        const asked = askChoice(options.projectRoot, dirName, readJson(questionFile));
        removeWorkingCopy(options.projectRoot, questionFile);
        return asked;
      });
    });

  return command;
}
