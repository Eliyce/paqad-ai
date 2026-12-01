// The hook twin of src/bundle: reads .paqad/configs/bundle.yaml with the same rules and
// defaults, without a YAML dependency. tests/unit/core/bundle-config-parity.test.ts keeps
// the two readers equal.
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const BUNDLE_CONFIG_PATH = '.paqad/configs/bundle.yaml';
export const DEFAULT_DISPLAY_NAME = 'paqad';
export const DEFAULT_PLUGIN_ID = 'paqad@eliyce';
export const DEFAULT_MARKETPLACE_KEY = 'eliyce';
export const DEFAULT_MARKETPLACE_REPO = 'Eliyce/paqad-claude-plugin';
export const DEFAULT_AGENT_PREFIX = 'paqad-';
export const DEFAULT_NAMESPACE = 'paqad';
export const DEFAULT_FRAMEWORK_LINK = '~/.paqad-ai/current';
export const DISPLAY_NAME_MAX = 40;

const PLUGIN_ID_RE = /^[a-z0-9-]+@[a-z0-9-]+$/;
const KEY_RE = /^[a-z0-9-]+$/;
const REPO_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9][A-Za-z0-9_.-]*$/;
const PREFIX_RE = /^[a-z0-9][a-z0-9-]*-$/;
const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-[0-9A-Za-z.-]+)?$/;
// No control characters, backticks, markdown marks or $ in a name the agent repeats.
const DISPLAY_BAD_RE = /[`*_[\]<>#|\\$]/;

// Line breaks, tabs and other control characters, checked by code point.
function hasControlCharacter(value) {
  return [...value].some((ch) => {
    const code = ch.charCodeAt(0);
    return code < 32 || code === 127;
  });
}

export function refusalWarning(field) {
  return `${BUNDLE_CONFIG_PATH} was refused: ${field} is not valid. None of its settings are used until it is fixed.`;
}

function indentOf(line) {
  const match = /^[ \t]*/.exec(line);
  return match ? match[0].length : 0;
}

function isContent(line) {
  const trimmed = line.trim();
  return trimmed !== '' && !trimmed.startsWith('#');
}

// A small nested reader for the three-level marketplace.source.* keys; one and two
// levels go through readYamlScalar.
// A quoted value keeps everything inside its quotes; a plain one drops a trailing comment.
// YAML nulls (~, null) and flow collections ({ }, [ ]) read as absent, like the TS reader
// refuses them.
function cleanBundleScalar(rest) {
  const value = rest.trim();
  const quote = value[0];
  if (quote === '"' || quote === "'") {
    const end = value.indexOf(quote, 1);
    return end === -1 ? undefined : value.slice(1, end);
  }
  let plain = ` ${value}`;
  const hash = plain.search(/[ \t]#/);
  if (hash !== -1) plain = plain.slice(0, hash);
  plain = plain.trim();
  if (plain === '' || plain === '~' || plain === 'null') return undefined;
  if (plain.startsWith('{') || plain.startsWith('[')) return FLOW;
  return plain;
}

const FLOW = Symbol('flow');
const FLOW_PARENT = '\u0000flow';

export function readYamlNested(text, path) {
  if (typeof text !== 'string') return undefined;
  const lines = text.split(/\r?\n/);
  let from = 0;
  let to = lines.length;
  let parentIndent = -1;
  for (let depth = 0; depth < path.length; depth += 1) {
    const key = path[depth];
    let found = -1;
    let levelIndent = -1;
    for (let i = from; i < to; i += 1) {
      const line = lines[i];
      if (!isContent(line)) continue;
      const indent = indentOf(line);
      if (indent <= parentIndent) break;
      if (levelIndent === -1) levelIndent = indent;
      if (indent !== levelIndent) continue;
      const body = line.trim();
      if (
        body.startsWith(`${key}:`) &&
        (body.length === key.length + 1 || /[ \t]/.test(body[key.length + 1]))
      ) {
        found = i;
        break;
      }
    }
    if (found === -1) return undefined;
    const rest = lines[found].trim().slice(key.length + 1);
    const value = cleanBundleScalar(rest);
    if (depth === path.length - 1) return value === FLOW ? undefined : value;
    if (value === FLOW) return FLOW_PARENT;
    from = found + 1;
    parentIndent = levelIndent;
    let end = lines.length;
    for (let i = from; i < lines.length; i += 1) {
      if (isContent(lines[i]) && indentOf(lines[i]) <= levelIndent) {
        end = i;
        break;
      }
    }
    to = end;
  }
  return undefined;
}

export function validateBundleFields(fields) {
  const bad = (field) => ({ status: 'invalid', field, warning: refusalWarning(field) });
  if (fields.schema_version !== '1') return bad('schema_version');
  const name = fields.display_name;
  if (
    typeof name !== 'string' ||
    name.trim() === '' ||
    name !== name.trim() ||
    name.length > DISPLAY_NAME_MAX ||
    DISPLAY_BAD_RE.test(name) ||
    hasControlCharacter(name)
  ) {
    return bad('display_name');
  }
  const pluginId = fields.plugin_id;
  if (typeof pluginId !== 'string' || !PLUGIN_ID_RE.test(pluginId)) return bad('plugin_id');
  const key = fields.marketplace_key;
  if (typeof key !== 'string' || !KEY_RE.test(key)) return bad('marketplace.key');
  if (fields.marketplace_source !== 'github') return bad('marketplace.source.source');
  const repo = fields.marketplace_repo;
  if (typeof repo !== 'string' || !REPO_RE.test(repo) || repo.split('/').includes('..')) {
    return bad('marketplace.source.repo');
  }
  let agentPrefix = DEFAULT_AGENT_PREFIX;
  if (fields.agent_prefix !== undefined) {
    if (!PREFIX_RE.test(fields.agent_prefix)) return bad('agent_prefix');
    agentPrefix = fields.agent_prefix;
  }
  const config = {
    schemaVersion: 1,
    displayName: name,
    pluginId,
    marketplaceKey: key,
    marketplaceRepo: repo,
    agentPrefix,
    namespace: pluginId.slice(0, pluginId.indexOf('@')),
  };
  if (fields.managed_version !== undefined) {
    if (!SEMVER_RE.test(fields.managed_version)) return bad('managed_version');
    config.managedVersion = fields.managed_version;
  }
  return { status: 'valid', config };
}

export function parseBundleConfigText(text) {
  return validateBundleFields({
    schema_version: readYamlNested(text, ['schema_version']),
    display_name: readYamlNested(text, ['display_name']),
    plugin_id: readYamlNested(text, ['plugin_id']),
    marketplace_key: readYamlNested(text, ['marketplace', 'key']),
    marketplace_source: readYamlNested(text, ['marketplace', 'source', 'source']),
    marketplace_repo: readYamlNested(text, ['marketplace', 'source', 'repo']),
    agent_prefix: readYamlNested(text, ['agent_prefix']),
    managed_version: readYamlNested(text, ['managed_version']),
  });
}

export function readBundleConfig(projectRoot) {
  let text;
  try {
    text = readFileSync(join(projectRoot, BUNDLE_CONFIG_PATH), 'utf8');
  } catch {
    return { status: 'absent' };
  }
  try {
    return parseBundleConfigText(text);
  } catch {
    return {
      status: 'invalid',
      field: 'schema_version',
      warning: refusalWarning('schema_version'),
    };
  }
}

export function validBundleConfig(projectRoot) {
  const read = readBundleConfig(projectRoot);
  return read.status === 'valid' ? read.config : undefined;
}

export function bundleConfigWarning(projectRoot) {
  const read = readBundleConfig(projectRoot);
  return read.status === 'invalid' ? read.warning : undefined;
}

export function displayName(projectRoot) {
  if (!projectRoot) return DEFAULT_DISPLAY_NAME;
  return validBundleConfig(projectRoot)?.displayName ?? DEFAULT_DISPLAY_NAME;
}

export function agentPrefix(projectRoot) {
  if (!projectRoot) return DEFAULT_AGENT_PREFIX;
  return validBundleConfig(projectRoot)?.agentPrefix ?? DEFAULT_AGENT_PREFIX;
}

export function pluginNamespace(projectRoot) {
  if (!projectRoot) return DEFAULT_NAMESPACE;
  return validBundleConfig(projectRoot)?.namespace ?? DEFAULT_NAMESPACE;
}

export function managedVersion(projectRoot) {
  if (!projectRoot) return undefined;
  return validBundleConfig(projectRoot)?.managedVersion;
}

export function pluginIdentity(projectRoot) {
  const config = projectRoot ? validBundleConfig(projectRoot) : undefined;
  if (!config) {
    return {
      pluginId: DEFAULT_PLUGIN_ID,
      marketplaceKey: DEFAULT_MARKETPLACE_KEY,
      marketplaceRepo: DEFAULT_MARKETPLACE_REPO,
    };
  }
  return {
    pluginId: config.pluginId,
    marketplaceKey: config.marketplaceKey,
    marketplaceRepo: config.marketplaceRepo,
  };
}

export function pluginId(projectRoot) {
  return pluginIdentity(projectRoot).pluginId;
}

export function bundleSlug(id) {
  const slug = String(id)
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  return slug === '' ? 'bundle' : slug;
}

export function bundleLinkReference(id) {
  return `~/.paqad-ai/bundles/${bundleSlug(id)}/current`;
}

export function frameworkLinkReference(projectRoot) {
  const config = projectRoot ? validBundleConfig(projectRoot) : undefined;
  return config ? bundleLinkReference(config.pluginId) : DEFAULT_FRAMEWORK_LINK;
}

function manifestName(root) {
  for (const dir of ['.claude-plugin', '.codex-plugin']) {
    const path = join(root, dir, 'plugin.json');
    if (!existsSync(path)) continue;
    try {
      const parsed = JSON.parse(readFileSync(path, 'utf8'));
      if (typeof parsed?.name === 'string') return parsed.name;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function segments(path) {
  let real = resolve(path);
  try {
    real = realpathSync(real);
  } catch {
    // keep the resolved path
  }
  return real.split(sep).filter((part) => part !== '');
}

export function pluginIdFromRoot(root) {
  const parts = segments(root);
  for (let i = parts.length - 4; i >= 0; i -= 1) {
    if (parts[i] !== 'cache' || parts[i - 1] !== 'plugins') continue;
    if (i + 3 !== parts.length - 1) continue;
    const market = parts[i + 1];
    const plugin = parts[i + 2];
    if (!market || !plugin) return undefined;
    const name = manifestName(resolve(root));
    if (name !== undefined && name !== plugin) return undefined;
    return `${plugin}@${market}`;
  }
  return undefined;
}

export function rootBelongsToPlugin(root, id) {
  if (pluginIdFromRoot(root) === id) return true;
  const [plugin, market] = id.split('@');
  const dataName = `${plugin}-${market}`;
  const raw = resolve(root).split(sep);
  const parts = segments(root);
  for (const list of [raw, parts]) {
    for (let i = 0; i < list.length - 1; i += 1) {
      if (list[i] === 'data' && list[i - 1] === 'plugins' && list[i + 1] === dataName) return true;
      if (list[i] === 'bundles' && list[i - 1] === '.paqad-ai' && list[i + 1] === bundleSlug(id)) {
        return true;
      }
    }
  }
  return false;
}

const OWN_PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

export function runningCopyFromEnv(env = process.env, ownRoot = OWN_PACKAGE_ROOT) {
  const roots = [];
  for (const key of ['CLAUDE_PLUGIN_ROOT', 'PLUGIN_ROOT', 'CLAUDE_PLUGIN_DATA', 'PLUGIN_DATA']) {
    const value = typeof env[key] === 'string' ? env[key].trim() : '';
    if (value) roots.push(value);
  }
  if (ownRoot) roots.push(ownRoot);
  return { roots };
}

export function bundleMode(projectRoot, running = runningCopyFromEnv()) {
  if (!projectRoot) return 'none';
  const read = readBundleConfig(projectRoot);
  if (read.status !== 'valid') return 'none';
  const id = read.config.pluginId;
  if (id === DEFAULT_PLUGIN_ID) return 'none';
  return running.roots.some((root) => rootBelongsToPlugin(root, id)) ? 'bundled' : 'hint';
}

// The hook twin of canonicalAgentName in src/bundle/current.ts: the project's namespace
// and prefix map to paqad: and paqad-, so the hook regexes stay one spelling.
export function canonicalAgentName(name, projectRoot) {
  if (typeof name !== 'string') return name;
  const config = projectRoot ? validBundleConfig(projectRoot) : undefined;
  let out = name;
  if (config && out.startsWith(`${config.namespace}:`)) {
    out = `${DEFAULT_NAMESPACE}:${out.slice(config.namespace.length + 1)}`;
  }
  const bare = out.startsWith(`${DEFAULT_NAMESPACE}:`)
    ? out.slice(DEFAULT_NAMESPACE.length + 1)
    : out;
  const head = out.slice(0, out.length - bare.length);
  if (
    config &&
    config.agentPrefix !== DEFAULT_AGENT_PREFIX &&
    bare.startsWith(config.agentPrefix)
  ) {
    return `${head}${DEFAULT_AGENT_PREFIX}${bare.slice(config.agentPrefix.length)}`;
  }
  return out;
}
