#!/usr/bin/env node
import { openQuestion } from 'paqad-ai';

const argv = process.argv.slice(2);
const projectRoot = argv[0];
if (!projectRoot || projectRoot === '--help' || projectRoot === '-h') {
  process.stdout.write(
    'Usage: node scripts/create.mjs <project-root> --category <c> --title <t> ' +
      '--context <ctx> --option <key>=<label> [--option ...] [--recommendation <key>] [--ask-anyway] ' +
      '[--workstream <id>] [--session <id>]\n',
  );
  process.exit(projectRoot ? 0 : 1);
}

const flags = { category: '', title: '', context: '', recommendation: null, askAnyway: false };
const option = [];
for (let i = 1; i < argv.length; i++) {
  const arg = argv[i];
  const value = argv[i + 1];
  if (arg === '--option') {
    const eq = (value ?? '').indexOf('=');
    if (eq === -1) {
      process.stderr.write(`--option must be <key>=<label>, got "${value}"\n`);
      process.exit(1);
    }
    option.push({ option_key: value.slice(0, eq), label: value.slice(eq + 1) });
    i++;
  } else if (['--category', '--title', '--context', '--workstream', '--session'].includes(arg)) {
    flags[arg.slice(2)] = value ?? '';
    i++;
  } else if (arg === '--ask-anyway') {
    flags.askAnyway = true;
  } else if (arg === '--recommendation') {
    flags.recommendation = value ?? null;
    i++;
  } else {
    process.stderr.write(`unknown argument: ${arg}\n`);
    process.exit(1);
  }
}

try {
  process.stdout.write(`${openQuestion(projectRoot, { ...flags, option })}\n`);
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
}
