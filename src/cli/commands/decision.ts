import { currentDisplayName } from '@/bundle/current.js';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { Command } from 'commander';

import {
  addWriteInOption,
  answerPendingDecision,
  assertAlwaysAllowed,
  assertMayAnswer,
  createPendingDecision,
  listContractDecisions,
  type ContractDecisionOption,
} from '@/decisions/authoring.js';
import {
  checkDecision,
  formatCreateOutput,
  printDecisionOutput,
  readEarlierAnswers,
  shellArg,
  suggestEarlierAnswer,
} from '@/decisions/earlier-answers.js';
import {
  assertNotStageAgent,
  listStandingAnswers,
  removeStandingAnswer,
} from '@/decisions/standing-answers.js';
import {
  REPLAY_KEY_FILE,
  extractReplayCases,
  runReplay,
  type ReplayKeyEntry,
  type ReplayRatings,
} from '@/decisions/scoring/replay.js';
import { adjudicate } from '@/decisions/scoring/adjudicate.js';
import { takeAutoPick } from '@/decisions/scoring/auto-pick.js';
import { overruleDecision } from '@/decisions/overrule.js';
import { recoverAnswers, specLineWriter } from '@/spec/answer-lines.js';
import { assertNotChoiceFinder } from '@/decisions/rating-agents.js';
import { improveDecision } from '@/decisions/scoring/improve.js';
import { rateBrief } from '@/decisions/scoring/rate-brief.js';
import { retryBrief } from '@/decisions/scoring/retry-brief.js';
import { markQuestionNotRated, scoreDecision } from '@/decisions/scoring/score-check.js';
import { writeFeatureDecisionsIndex } from '@/feature-evidence/decisions-index.js';
import { activeChangeKey, resolveActiveChange } from '@/feature-evidence/stage-ledger.js';
import { DECISION_CATEGORIES } from '@/planning/decision-packet.js';

function collectOption(
  value: string,
  previous: ContractDecisionOption[] = [],
): ContractDecisionOption[] {
  const eq = value.indexOf('=');
  if (eq === -1) {
    throw new Error(`--option must be <key>=<label>, got "${value}"`);
  }
  return [...previous, { option_key: value.slice(0, eq), label: value.slice(eq + 1) }];
}

function editDistance(a: string, b: string): number {
  const rows = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = 0; i <= a.length; i++) rows[i][0] = i;
  for (let j = 0; j <= b.length; j++) rows[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      rows[i][j] = Math.min(rows[i - 1][j] + 1, rows[i][j - 1] + 1, rows[i - 1][j - 1] + cost);
    }
  }
  return rows[a.length][b.length];
}

function nearestCategory(input: string): string {
  let best: string = DECISION_CATEGORIES[0];
  let bestDist = Infinity;
  for (const category of DECISION_CATEGORIES) {
    const dist = editDistance(input, category);
    if (dist < bestDist) {
      bestDist = dist;
      best = category;
    }
  }
  return best;
}

function fail(message: string): void {
  console.error(message);
  process.exitCode = 1;
}

function failWith(error: unknown): void {
  fail(error instanceof Error ? error.message : String(error));
}

interface CreateOptions {
  projectRoot: string;
  workstream?: string;
  category: string;
  title: string;
  context: string;
  option?: ContractDecisionOption[];
  recommendation?: string;
  session?: string;
  askAnyway?: boolean;
}

interface ResolveOptions {
  projectRoot: string;
  early?: string;
  other?: string;
  always?: boolean;
  session?: string;
}

export function createDecisionCommand(): Command {
  const command = new Command('decision').description(
    'Create, resolve, or list Decision Pause packets (the install-resolved verb the ' +
      'Decision Pause Contract names — works in any onboarded project)',
  );
  command.hook('preAction', (_command, action) => {
    const { projectRoot } = action.opts<{ projectRoot?: string }>();
    if (projectRoot !== undefined) recoverAnswers(projectRoot);
  });

  command
    .command('create')
    .description('Open a decision packet (mints a D-<ULID> id; validates the category)')
    .requiredOption('--category <category>', 'one of the Decision Pause categories')
    .requiredOption('--title <title>', 'short title')
    .requiredOption('--context <context>', 'why this decision is needed')
    .option('--option <key=label>', 'an option (repeatable, at least 2)', collectOption)
    .option('--recommendation <key>', 'option_key you recommend')
    .option('--ask-anyway', 'Open the question even when a standing answer matches')
    .option(
      '--workstream <id>',
      'The plan workstream this packet blocks (defaults to SE_WORKSTREAM when set)',
    )
    .option('--session <id>', 'Session whose active change the packet belongs to')
    .option('--project-root <path>', 'Project root', process.cwd())
    .action((options: CreateOptions) => {
      if (!(DECISION_CATEGORIES as readonly string[]).includes(options.category)) {
        fail(
          `Unknown category "${options.category}". Did you mean "${nearestCategory(options.category)}"? ` +
            `Valid categories: ${DECISION_CATEGORIES.join(', ')}.`,
        );
        return;
      }
      try {
        const result = createPendingDecision(options.projectRoot, {
          category: options.category,
          title: options.title,
          context: options.context,
          options: options.option ?? [],
          recommendation: options.recommendation ?? null,
          change: activeChangeKey(options.projectRoot, options.session),
          workstream: options.workstream ?? (process.env.SE_WORKSTREAM?.trim() || null),
          askAnyway: options.askAnyway === true,
          agentWorded: true,
          scored: true,
        });
        if (result.reused) {
          const active = resolveActiveChange(options.projectRoot, options.session);
          if (active) {
            writeFeatureDecisionsIndex(options.projectRoot, active.dirName, {
              sessionId: active.sessionId,
            });
          }
        }
        console.log(printDecisionOutput(formatCreateOutput(options.projectRoot, result)));
      } catch (error) {
        failWith(error);
      }
    });

  command
    .command('resolve')
    .description('Resolve a pending packet (moves it to resolved/); --other adds a write-in')
    .argument('<id>', 'the D-<ULID> id')
    .argument('<chosen>', 'the chosen option_key (ignored when --other is given)')
    .argument('[rationale...]', 'optional free-text rationale')
    .option('--other <text>', 'resolve to a minted write-in option with this label')
    .option('--early <reason>', 'answer now although auto still has steps left, and say why')
    .option('--always', 'also keep this answer as a standing answer for this question')
    .option('--session <id>', 'Session whose active change the decision belongs to')
    .option('--project-root <path>', 'Project root', process.cwd())
    .action((id: string, chosen: string, rationale: string[], options: ResolveOptions) => {
      try {
        assertNotChoiceFinder(options.projectRoot, 'answer a question');
        if (options.always) assertAlwaysAllowed(options.projectRoot, id, options.other);
        assertMayAnswer(options.projectRoot, id, chosen, {
          early: options.early,
          ...(options.other
            ? {
                command: `paqad-ai decision resolve ${id} other --other ${shellArg(options.other)}`,
              }
            : {}),
        });
        const chosenKey = options.other
          ? addWriteInOption(options.projectRoot, id, options.other)
          : chosen;
        const active = resolveActiveChange(options.projectRoot, options.session);
        const { path, rule } = answerPendingDecision(
          options.projectRoot,
          id,
          chosenKey,
          rationale.join(' '),
          {
            change: active ? active.key : null,
            always: options.always === true,
            early: options.early,
            specLines: specLineWriter(options.projectRoot),
          },
        );
        if (active) {
          writeFeatureDecisionsIndex(options.projectRoot, active.dirName, {
            sessionId: active.sessionId,
          });
        }
        console.log(
          JSON.stringify(
            { path, chosen: chosenKey, ...(rule ? { standing_answer: rule.id } : {}) },
            null,
            2,
          ),
        );
      } catch (error) {
        failWith(error);
      }
    });

  command
    .command('score')
    .description('Rate a question: the lens answers go in a file, the script writes the stars')
    .argument('<id>', 'the D-<ULID> id')
    .argument('[file]', 'JSON file with the yes or no answers, reasons and evidence')
    .option('--not-rated <reason>', 'ask the question as not rated, with this reason')
    .option('--project-root <path>', 'Project root', process.cwd())
    .action(
      (
        id: string,
        file: string | undefined,
        options: { projectRoot: string; notRated?: string },
      ) => {
        try {
          assertNotChoiceFinder(options.projectRoot, 'rate a question');
          if (options.notRated !== undefined) {
            console.log(
              JSON.stringify(
                markQuestionNotRated(options.projectRoot, id, options.notRated),
                null,
                2,
              ),
            );
            return;
          }
          if (file === undefined) throw new Error('Give the score file, or --not-rated <reason>.');
          const raw = JSON.parse(readFileSync(file, 'utf8')) as unknown;
          console.log(JSON.stringify(scoreDecision(options.projectRoot, id, raw), null, 2));
        } catch (error) {
          failWith(error);
        }
      },
    );

  command
    .command('retry-brief')
    .description('Print the improver brief for a question below the bar: options and full history')
    .argument('<id>', 'the D-<ULID> id')
    .option('--project-root <path>', 'Project root', process.cwd())
    .action((id: string, options: { projectRoot: string }) => {
      try {
        console.log(JSON.stringify(retryBrief(options.projectRoot, id), null, 2));
      } catch (error) {
        failWith(error);
      }
    });

  const replay = command
    .command('replay')
    .description(
      'Replay resolved decisions blind and count how often the stars pick the owner answer',
    );

  replay
    .command('cases')
    .description(
      'Write 13 overruled and 13 accepted decisions as blind cases, the key stays in the ledger',
    )
    .option('--out <file>', 'Write the blind cases here as well as printing them')
    .option('--project-root <path>', 'Project root', process.cwd())
    .action((options: { projectRoot: string; out?: string }) => {
      try {
        const extracted = extractReplayCases(options.projectRoot);
        const keyPath = join(options.projectRoot, REPLAY_KEY_FILE);
        mkdirSync(dirname(keyPath), { recursive: true });
        writeFileSync(keyPath, `${JSON.stringify(extracted.key, null, 2)}\n`);
        const printed = JSON.stringify({ cases: extracted.cases, short: extracted.short }, null, 2);
        if (options.out) writeFileSync(options.out, `${printed}\n`);
        console.log(printed);
      } catch (error) {
        failWith(error);
      }
    });

  replay
    .command('run')
    .description('Score the agent ratings per case and print the go or no-go table')
    .argument('<ratings-file>', 'JSON file: { cases: [{ case_id, options: [...] }] }')
    .option('--key <file>', 'The answer key written by replay cases')
    .option('--project-root <path>', 'Project root', process.cwd())
    .action((file: string, options: { projectRoot: string; key?: string }) => {
      try {
        const ratings = JSON.parse(readFileSync(file, 'utf8')) as ReplayRatings;
        const key = JSON.parse(
          readFileSync(options.key ?? join(options.projectRoot, REPLAY_KEY_FILE), 'utf8'),
        ) as ReplayKeyEntry[];
        const report = runReplay(ratings, key);
        console.log(report.table.join('\n'));
      } catch (error) {
        failWith(error);
      }
    });

  command
    .command('rate-brief')
    .description('Print the blind brief for the rater: question, options, lenses and file format')
    .argument('<id>', 'the D-<ULID> id')
    .option('--project-root <path>', 'Project root', process.cwd())
    .action((id: string, options: { projectRoot: string }) => {
      try {
        console.log(JSON.stringify(rateBrief(options.projectRoot, id), null, 2));
      } catch (error) {
        failWith(error);
      }
    });

  command
    .command('improve')
    .description('Save the improver options as a waiting improvement; the rater scores it next')
    .argument('<id>', 'the D-<ULID> id')
    .argument('<file>', 'JSON file: { options: [...], replaced: [...] }')
    .option('--solo', 'the host has no subagents: one agent does both steps, a person decides')
    .option('--project-root <path>', 'Project root', process.cwd())
    .action((id: string, file: string, options: { projectRoot: string; solo?: boolean }) => {
      try {
        assertNotChoiceFinder(options.projectRoot, 'improve a question');
        const raw = JSON.parse(readFileSync(file, 'utf8')) as unknown;
        console.log(
          JSON.stringify(
            improveDecision(options.projectRoot, id, raw, { solo: options.solo === true }),
            null,
            2,
          ),
        );
      } catch (error) {
        failWith(error);
      }
    });

  command
    .command('adjudicate')
    .description('Apply the Adjudicator file of struck yes answers and re-add the stars')
    .argument('<id>', 'the D-<ULID> id')
    .argument('<file>', 'JSON file: { adjudicator: { agent, model }, flips: [...] }')
    .option('--project-root <path>', 'Project root', process.cwd())
    .action((id: string, file: string, options: { projectRoot: string }) => {
      try {
        assertNotChoiceFinder(options.projectRoot, 'check a rating');
        const raw = JSON.parse(readFileSync(file, 'utf8')) as unknown;
        console.log(JSON.stringify(adjudicate(options.projectRoot, id, raw), null, 2));
      } catch (error) {
        failWith(error);
      }
    });

  command
    .command('auto')
    .description('Take the starred pick when auto is on and the question is eligible')
    .argument('<id>', 'the D-<ULID> id')
    .option('--model <name>', 'The model the session runs on, recorded with the answer')
    .option('--project-root <path>', 'Project root', process.cwd())
    .action((id: string, options: { projectRoot: string; model?: string }) => {
      try {
        assertNotChoiceFinder(options.projectRoot, 'let auto take an option');
        const result = takeAutoPick(options.projectRoot, id, {
          model: options.model,
          specLines: specLineWriter(options.projectRoot),
        });
        console.log(
          JSON.stringify(
            result.taken
              ? {
                  taken: true,
                  id,
                  chosen: result.chosen,
                  say: `Decided by ${currentDisplayName()} (AI)`,
                }
              : {
                  taken: false,
                  id,
                  reason: result.reason,
                  ...(result.next_step ? { next_step: result.next_step } : {}),
                },
            null,
            2,
          ),
        );
      } catch (error) {
        failWith(error);
      }
    });

  command
    .command('overrule')
    .description('Overrule an AI answer: a new answer by a person that links to the old one')
    .argument('<id>', 'the D-<ULID> id of the AI answer')
    .argument('<option>', 'the option_key you choose instead')
    .argument('[rationale...]', 'why')
    .option('--session <id>', 'Session whose active change the answer belongs to')
    .option('--project-root <path>', 'Project root', process.cwd())
    .action(
      (
        id: string,
        optionKey: string,
        rationale: string[],
        options: { projectRoot: string; session?: string },
      ) => {
        try {
          assertNotChoiceFinder(options.projectRoot, 'overrule an answer');
          const result = overruleDecision(
            options.projectRoot,
            id,
            optionKey,
            rationale.join(' '),
            options.session,
            specLineWriter(options.projectRoot),
          );
          console.log(JSON.stringify(result, null, 2));
        } catch (error) {
          failWith(error);
        }
      },
    );

  command
    .command('check')
    .description('Print the earlier answers to check first, or the question block once checked')
    .argument('<id>', 'the D-<ULID> id')
    .option('--read <D-id...>', 'print up to 5 offered answers in full, and nothing else')
    .option('--early <reason>', 'print the question although auto still has steps left')
    .option('--project-root <path>', 'Project root', process.cwd())
    .action((id: string, options: { projectRoot: string; read?: string[]; early?: string }) => {
      try {
        console.log(
          printDecisionOutput(
            options.read
              ? readEarlierAnswers(options.projectRoot, id, options.read)
              : checkDecision(options.projectRoot, id, options.early),
          ),
        );
      } catch (error) {
        failWith(error);
      }
    });

  command
    .command('suggest')
    .description('Record which earlier answer fits this question, or that none does')
    .argument('<id>', 'the D-<ULID> id')
    .option('--earlier <id>', 'the earlier decision whose answer fits')
    .option('--option <key>', "this question's option_key for that answer")
    .option('--none', 'no earlier answer fits')
    .option('--reason <text>', 'why it fits, or why none does')
    .option('--project-root <path>', 'Project root', process.cwd())
    .action(
      (
        id: string,
        options: {
          projectRoot: string;
          earlier?: string;
          option?: string;
          none?: boolean;
          reason?: string;
        },
      ) => {
        try {
          console.log(
            JSON.stringify(suggestEarlierAnswer(options.projectRoot, id, options), null, 2),
          );
        } catch (error) {
          failWith(error);
        }
      },
    );

  const standing = command
    .command('standing')
    .description('List or remove the standing answers that skip a question');

  standing
    .command('list')
    .description('Print the standing answers')
    .option('--project-root <path>', 'Project root', process.cwd())
    .action((options: { projectRoot: string }) => {
      try {
        console.log(JSON.stringify(listStandingAnswers(options.projectRoot), null, 2));
      } catch (error) {
        failWith(error);
      }
    });

  standing
    .command('remove')
    .description('Remove one standing answer, so its question is asked again')
    .argument('<id>', 'the rule id')
    .option('--project-root <path>', 'Project root', process.cwd())
    .action((id: string, options: { projectRoot: string }) => {
      try {
        assertNotStageAgent('remove a standing answer');
        const rule = removeStandingAnswer(options.projectRoot, id);
        console.log(JSON.stringify({ removed: rule.id }, null, 2));
      } catch (error) {
        failWith(error);
      }
    });

  command
    .command('list')
    .description('List pending and resolved decision packets')
    .option('--project-root <path>', 'Project root', process.cwd())
    .option('--json', 'emit machine-readable JSON')
    .action((options: { projectRoot: string; json?: boolean }) => {
      const rows = listContractDecisions(options.projectRoot);
      if (options.json) {
        console.log(JSON.stringify(rows, null, 2));
        return;
      }
      if (rows.length === 0) {
        console.log('No decision packets found.');
        return;
      }
      for (const row of rows) {
        console.log(`${row.status.padEnd(8)} ${row.id}  [${row.category}]  ${row.title}`);
      }
    });

  return command;
}
