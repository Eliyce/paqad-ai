import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

export const MARKETPLACE_VARIABLE = 'PAQAD_MARKETPLACE_REPO';
export const MARKETPLACE_TOKEN = 'PAQAD_MARKETPLACE_PUSH_TOKEN';
export const MARKETPLACE_ENVIRONMENT = 'marketplace-release';
export const MARKETPLACE_FILE = '.claude-plugin/marketplace.json';
export const MARKETPLACE_ENTRY = 'paqad';
export const MARKETPLACE_PLUGIN_REPO = 'Eliyce/paqad-claude-plugin';
export const MARKETPLACE_UNSET_NOTICE = `::notice::${MARKETPLACE_VARIABLE} is not set, so the release lists the plugin only in the marketplace file of ${MARKETPLACE_PLUGIN_REPO}.`;

const REPO_NAME = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/;
const RELEASE_VERSION = /^\d+\.\d+\.\d+$/;
const PUSH_REJECTED = /\[rejected\]|non-fast-forward|fetch first|failed to push some refs/;
const GIT_TIMEOUT_MS = 120_000;
const BOT_NAME = 'github-actions[bot]';
const BOT_EMAIL = '41898282+github-actions[bot]@users.noreply.github.com';

export class MarketplaceRefusal extends Error {
  constructor(message) {
    super(message);
    this.name = 'MarketplaceRefusal';
  }
}

export function marketplaceRepo(env = process.env) {
  const raw = env[MARKETPLACE_VARIABLE];
  if (typeof raw !== 'string' || raw.trim() === '') return null;
  const repo = raw.trim();
  const name = repo.split('/')[1] ?? '';
  if (!REPO_NAME.test(repo) || name === '.' || name === '..' || name.endsWith('.git')) {
    throw new MarketplaceRefusal(
      `${MARKETPLACE_VARIABLE} must be a GitHub repository as owner/name, not "${repo}". Nothing was written.`,
    );
  }
  return repo;
}

export function marketplaceRemote(repo) {
  return `https://github.com/${repo}.git`;
}

export function entrySource(version, pluginRepo = MARKETPLACE_PLUGIN_REPO) {
  return { source: 'github', repo: pluginRepo, ref: `v${version}` };
}

function skipSpace(text, at) {
  let i = at;
  while (i < text.length && /\s/.test(text[i])) i++;
  return i;
}

function scanString(text, at) {
  let i = at + 1;
  while (i < text.length) {
    if (text[i] === '\\') i += 2;
    else if (text[i] === '"') return i + 1;
    else i++;
  }
  throw new MarketplaceRefusal('The marketplace file has an unterminated string.');
}

function scanValue(text, at) {
  const i = skipSpace(text, at);
  const open = text[i];
  if (open === '"') return scanString(text, i);
  if (open === '{' || open === '[') {
    const close = open === '{' ? '}' : ']';
    let j = skipSpace(text, i + 1);
    if (text[j] === close) return j + 1;
    for (;;) {
      if (open === '{') {
        j = skipSpace(text, scanString(text, skipSpace(text, j)));
        j += 1;
      }
      j = skipSpace(text, scanValue(text, j));
      if (text[j] === ',') {
        j += 1;
        continue;
      }
      if (text[j] === close) return j + 1;
      throw new MarketplaceRefusal('The marketplace file is not valid JSON.');
    }
  }
  const literal = /^(?:true|false|null|-?\d[\d.eE+-]*)/.exec(text.slice(i));
  if (!literal) throw new MarketplaceRefusal('The marketplace file is not valid JSON.');
  return i + literal[0].length;
}

function arrayItems(text, at) {
  const items = [];
  let i = skipSpace(text, at + 1);
  if (text[i] === ']') return items;
  for (;;) {
    const start = skipSpace(text, i);
    const end = scanValue(text, start);
    items.push({ start, end });
    i = skipSpace(text, end);
    if (text[i] !== ',') return items;
    i += 1;
  }
}

export function pluginEntries(text) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new MarketplaceRefusal('The marketplace file is not valid JSON.');
  }
  if (typeof parsed !== 'object' || parsed === null || !Array.isArray(parsed.plugins)) {
    throw new MarketplaceRefusal('The marketplace file has no plugins list.');
  }
  let i = skipSpace(text, 0) + 1;
  let ranges = null;
  i = skipSpace(text, i);
  while (text[i] !== '}') {
    const keyEnd = scanString(text, i);
    const key = JSON.parse(text.slice(i, keyEnd));
    const valueStart = skipSpace(text, skipSpace(text, keyEnd) + 1);
    const valueEnd = scanValue(text, valueStart);
    if (key === 'plugins') ranges = arrayItems(text, valueStart);
    i = skipSpace(text, valueEnd);
    if (text[i] === ',') i = skipSpace(text, i + 1);
  }
  if (!ranges || ranges.length !== parsed.plugins.length) {
    throw new MarketplaceRefusal('The marketplace file plugins list could not be read.');
  }
  return ranges.map((range, index) => ({ ...range, entry: parsed.plugins[index] }));
}

function ownEntry(text, name) {
  const own = pluginEntries(text).filter((item) => item?.entry?.name === name);
  if (own.length === 0) {
    throw new MarketplaceRefusal(
      `The marketplace file has no entry named ${name}. Add it once by hand; the release only updates it.`,
    );
  }
  if (own.length > 1) {
    throw new MarketplaceRefusal(`The marketplace file has ${own.length} entries named ${name}.`);
  }
  return own[0];
}

export function entryVersion(text, name = MARKETPLACE_ENTRY) {
  const version = ownEntry(text, name).entry.version;
  return typeof version === 'string' ? version : null;
}

export function isEntryLive(
  text,
  { version, pluginRepo = MARKETPLACE_PLUGIN_REPO, name = MARKETPLACE_ENTRY },
) {
  const { entry } = ownEntry(text, name);
  return (
    entry.version === version && isDeepStrictEqual(entry.source, entrySource(version, pluginRepo))
  );
}

function withRelease(entry, source, version) {
  const next = {};
  for (const [key, value] of Object.entries(entry)) {
    if (key === 'source') next.source = source;
    else if (key === 'version') next.version = version;
    else next[key] = value;
    if (key === 'source' && !('version' in entry)) next.version = version;
  }
  if (!('source' in next)) next.source = source;
  if (!('version' in next)) next.version = version;
  return next;
}

function formatLike(text, start, end, value) {
  const original = text.slice(start, end);
  if (!original.includes('\n')) return JSON.stringify(value);
  const lineStart = text.lastIndexOf('\n', start - 1) + 1;
  const lead = text.slice(lineStart, start);
  const indent = /^\s*$/.test(lead) ? lead : '';
  const second = original.split('\n')[1] ?? '';
  const inner = /^\s*/.exec(second)[0];
  const unit = inner.length > indent.length ? inner.slice(indent.length) : '  ';
  return JSON.stringify(value, null, unit).split('\n').join(`\n${indent}`);
}

export function assertOnlyOwnEntryChanged(before, after, name = MARKETPLACE_ENTRY) {
  const was = ownEntry(before, name);
  const now = ownEntry(after, name);
  const restBefore = [before.slice(0, was.start), before.slice(was.end)];
  const restAfter = [after.slice(0, now.start), after.slice(now.end)];
  if (restBefore[0] !== restAfter[0] || restBefore[1] !== restAfter[1]) {
    throw new MarketplaceRefusal(
      `The update would change more than the ${name} entry, so nothing was written.`,
    );
  }
}

export function updateEntryText(
  text,
  { version, pluginRepo = MARKETPLACE_PLUGIN_REPO, name = MARKETPLACE_ENTRY },
) {
  if (!RELEASE_VERSION.test(version ?? '')) {
    throw new MarketplaceRefusal(`${String(version)} is not a released version.`);
  }
  const own = ownEntry(text, name);
  const source = entrySource(version, pluginRepo);
  if (own.entry.version === version && isDeepStrictEqual(own.entry.source, source)) {
    return { text, changed: false, entry: own.entry };
  }
  const entry = withRelease(own.entry, source, version);
  const after =
    text.slice(0, own.start) + formatLike(text, own.start, own.end, entry) + text.slice(own.end);
  assertOnlyOwnEntryChanged(text, after, name);
  return { text: after, changed: true, entry };
}

export function withPushToken(env, token) {
  const auth = Buffer.from(`x-access-token:${token}`).toString('base64');
  const count = Number(env.GIT_CONFIG_COUNT ?? 0) || 0;
  return {
    ...env,
    [`GIT_CONFIG_KEY_${count}`]: 'http.https://github.com/.extraheader',
    [`GIT_CONFIG_VALUE_${count}`]: `AUTHORIZATION: basic ${auth}`,
    GIT_CONFIG_COUNT: String(count + 1),
  };
}

function git(args, env) {
  const result = spawnSync('git', args, { encoding: 'utf8', env, timeout: GIT_TIMEOUT_MS });
  if (result.error) throw result.error;
  return { status: result.status, stdout: result.stdout.trim(), stderr: result.stderr.trim() };
}

function mustGit(args, env, what) {
  const result = git(args, env);
  if (result.status !== 0) throw new Error(`${what} failed: ${result.stderr || result.stdout}`);
  return result.stdout;
}

function withClone(repo, env, use) {
  const dir = mkdtempSync(join(tmpdir(), 'paqad-marketplace-'));
  try {
    mustGit(
      ['clone', '--quiet', '--depth', '1', marketplaceRemote(repo), dir],
      env,
      `Reading ${repo}`,
    );
    return use(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function readFileIn(dir, repo) {
  const file = join(dir, MARKETPLACE_FILE);
  if (!existsSync(file)) throw new MarketplaceRefusal(`${repo} has no ${MARKETPLACE_FILE}.`);
  return readFileSync(file, 'utf8');
}

export function readMarketplaceFile(repo, env = process.env) {
  return withClone(repo, env, (dir) => readFileIn(dir, repo));
}

export function publishEntry({
  repo,
  version,
  pluginRepo = MARKETPLACE_PLUGIN_REPO,
  dryRun = false,
  env = process.env,
  log = console.log,
  attempts = 3,
  beforePush,
}) {
  const target = `${pluginRepo} v${version}`;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    const outcome = withClone(repo, env, (dir) => {
      const update = updateEntryText(readFileIn(dir, repo), { version, pluginRepo });
      if (!update.changed) {
        log(
          `The ${MARKETPLACE_ENTRY} entry in ${repo} already points at ${target}; nothing to commit.`,
        );
        return { changed: false, pushed: false, attempt };
      }
      if (dryRun) {
        log(`Dry run: the ${MARKETPLACE_ENTRY} entry in ${repo} would point at ${target}:`);
        log(JSON.stringify(update.entry, null, 2));
        return { changed: true, pushed: false, attempt };
      }
      writeFileSync(join(dir, MARKETPLACE_FILE), update.text);
      mustGit(['-C', dir, 'add', MARKETPLACE_FILE], env, 'git add');
      mustGit(
        [
          '-C',
          dir,
          '-c',
          `user.name=${BOT_NAME}`,
          '-c',
          `user.email=${BOT_EMAIL}`,
          'commit',
          '--quiet',
          '-m',
          `paqad v${version}`,
        ],
        env,
        'git commit',
      );
      if (beforePush) beforePush(attempt);
      const push = git(['-C', dir, 'push', '--quiet', 'origin', 'HEAD'], env);
      if (push.status === 0) {
        log(`The ${MARKETPLACE_ENTRY} entry in ${repo} now points at ${target}.`);
        return { changed: true, pushed: true, attempt };
      }
      if (!PUSH_REJECTED.test(push.stderr)) {
        throw new Error(`Pushing to ${repo} failed: ${push.stderr || push.stdout}`);
      }
      log(
        `${repo} moved during the update; reading its marketplace file again (attempt ${attempt} of ${attempts}).`,
      );
      return null;
    });
    if (outcome) return outcome;
  }
  throw new Error(
    `${repo} kept moving, so the ${MARKETPLACE_ENTRY} entry was not updated after ${attempts} attempts.`,
  );
}
