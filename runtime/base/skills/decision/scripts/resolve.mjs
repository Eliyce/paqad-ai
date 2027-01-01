#!/usr/bin/env node
import { answerQuestion } from 'paqad-ai';

const args = process.argv.slice(2);
const always = args.includes('--always');
const earlyAt = args.indexOf('--early');
const early = earlyAt === -1 ? undefined : (args.splice(earlyAt, 2)[1] ?? '');
const [projectRoot, id, chosen, ...rationaleParts] = args.filter((arg) => arg !== '--always');
const help = projectRoot === '--help' || projectRoot === '-h';
if (help || !projectRoot || !id || !chosen) {
  process.stdout.write(
    'Usage: node scripts/resolve.mjs <project-root> <id> <chosen> [rationale] [--always] [--early <reason>]\n',
  );
  process.exit(help ? 0 : 1);
}

try {
  const { path, rule } = answerQuestion(projectRoot, id, chosen, {
    rationale: rationaleParts.join(' '),
    always,
    ...(early === undefined ? {} : { early }),
  });
  process.stdout.write(
    `${JSON.stringify({ path, ...(rule ? { standing_answer: rule.id } : {}) }, null, 2)}\n`,
  );
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
}
