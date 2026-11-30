#!/usr/bin/env node
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  MARKETPLACE_ENTRY,
  MARKETPLACE_ENVIRONMENT,
  MARKETPLACE_TOKEN,
  MARKETPLACE_UNSET_NOTICE,
  isEntryLive,
  marketplaceRepo,
  publishEntry,
  readMarketplaceFile,
  withPushToken,
} from './lib/marketplace-entry.mjs';

const RELEASE_VERSION = /^\d+\.\d+\.\d+$/;

export function release(args, env = process.env, log = console.log) {
  const repo = marketplaceRepo(env);
  if (!repo) {
    log(MARKETPLACE_UNSET_NOTICE);
    return 0;
  }
  const version = env.RELEASED_VERSION ?? '';
  if (!RELEASE_VERSION.test(version)) {
    log(`::error::RELEASED_VERSION must be the released version, not "${version}".`);
    return 1;
  }
  const dryRun = args.includes('--dry-run');
  const token = env[MARKETPLACE_TOKEN] ?? '';
  if (!dryRun && token === '') {
    log(
      `::error::${MARKETPLACE_TOKEN} is not set. Add a fine-grained token that can write contents of ${repo} only, as a secret of the ${MARKETPLACE_ENVIRONMENT} environment, then re-run this job.`,
    );
    return 1;
  }
  const gitEnv = token === '' ? env : withPushToken(env, token);
  publishEntry({ repo, version, dryRun, env: gitEnv, log });
  if (dryRun) return 0;
  if (!isEntryLive(readMarketplaceFile(repo, gitEnv), { version })) {
    log(
      `::error::The ${MARKETPLACE_ENTRY} entry in ${repo} does not read back at v${version} on its default branch, so it is not live.`,
    );
    return 1;
  }
  log(`The ${MARKETPLACE_ENTRY} entry in ${repo} reads back at v${version}; it is live.`);
  return 0;
}

function main(argv) {
  const [command, ...args] = argv;
  if (command === 'release') return release(args);
  console.error('Usage: node scripts/marketplace-entry.mjs release [--dry-run]');
  return 1;
}

function isDirectRun() {
  return (
    process.argv[1] !== undefined &&
    import.meta.url === pathToFileURL(resolve(process.argv[1])).href
  );
}

if (isDirectRun()) {
  try {
    process.exit(main(process.argv.slice(2)));
  } catch (error) {
    console.log(`::error::${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
