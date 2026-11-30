import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import YAML from 'yaml';

/** The one committed file a bundling plugin writes. It is both its config and its marker. */
export const BUNDLE_CONFIG_PATH = '.paqad/configs/bundle.yaml';

export const DEFAULT_DISPLAY_NAME = 'paqad';
export const DEFAULT_PLUGIN_ID = 'paqad@eliyce';
export const DEFAULT_MARKETPLACE_KEY = 'eliyce';
export const DEFAULT_MARKETPLACE_REPO = 'Eliyce/paqad-claude-plugin';
export const DEFAULT_AGENT_PREFIX = 'paqad-';
export const DEFAULT_NAMESPACE = 'paqad';
export const DEFAULT_FRAMEWORK_LINK = '~/.paqad-ai/current';
export const DISPLAY_NAME_MAX = 40;

export interface PluginIdentity {
  pluginId: string;
  marketplaceKey: string;
  marketplaceRepo: string;
}

export interface BundleConfig extends PluginIdentity {
  schemaVersion: 1;
  displayName: string;
  agentPrefix: string;
  namespace: string;
  managedVersion?: string;
}

export type BundleRead =
  | { status: 'absent' }
  | { status: 'valid'; config: BundleConfig }
  | { status: 'invalid'; field: string; warning: string };

const PLUGIN_ID_RE = /^[a-z0-9-]+@[a-z0-9-]+$/;
const KEY_RE = /^[a-z0-9-]+$/;
const REPO_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9][A-Za-z0-9_.-]*$/;
const PREFIX_RE = /^[a-z0-9][a-z0-9-]*-$/;
const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-[0-9A-Za-z.-]+)?$/;
// No line breaks, backticks or markdown control characters in a name the agent repeats.
const DISPLAY_BAD_RE = /[`*_[\]<>#|\\$]/;

/** Line breaks, tabs and other control characters, checked by code point. */
function hasControlCharacter(value: string): boolean {
  return [...value].some((ch) => {
    const code = ch.charCodeAt(0);
    return code < 32 || code === 127;
  });
}

export function refusalWarning(field: string): string {
  return `${BUNDLE_CONFIG_PATH} was refused: ${field} is not valid. None of its settings are used until it is fixed.`;
}

function asText(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return String(value);
  return undefined;
}

export function isExactSemver(value: unknown): value is string {
  return typeof value === 'string' && SEMVER_RE.test(value);
}

export function isValidDisplayName(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.trim() !== '' &&
    value === value.trim() &&
    value.length <= DISPLAY_NAME_MAX &&
    !DISPLAY_BAD_RE.test(value) &&
    !hasControlCharacter(value)
  );
}

export function isValidRepo(value: unknown): value is string {
  return typeof value === 'string' && REPO_RE.test(value) && !value.split('/').includes('..');
}

/**
 * Validate the already-parsed fields of bundle.yaml. Both readers (this one and the
 * hook twin) hand their flat field values here or to the same rules, so they agree.
 */
export function validateBundleFields(fields: {
  schema_version?: unknown;
  display_name?: unknown;
  plugin_id?: unknown;
  marketplace_key?: unknown;
  marketplace_source?: unknown;
  marketplace_repo?: unknown;
  agent_prefix?: unknown;
  managed_version?: unknown;
}): BundleRead {
  const bad = (field: string): BundleRead => ({
    status: 'invalid',
    field,
    warning: refusalWarning(field),
  });
  if (asText(fields.schema_version) !== '1') return bad('schema_version');
  if (!isValidDisplayName(fields.display_name)) return bad('display_name');
  const pluginId = fields.plugin_id;
  if (typeof pluginId !== 'string' || !PLUGIN_ID_RE.test(pluginId)) return bad('plugin_id');
  const key = fields.marketplace_key;
  if (typeof key !== 'string' || !KEY_RE.test(key)) return bad('marketplace.key');
  if (fields.marketplace_source !== 'github') return bad('marketplace.source.source');
  if (!isValidRepo(fields.marketplace_repo)) return bad('marketplace.source.repo');
  let agentPrefix = DEFAULT_AGENT_PREFIX;
  if (fields.agent_prefix !== undefined && fields.agent_prefix !== null) {
    if (typeof fields.agent_prefix !== 'string' || !PREFIX_RE.test(fields.agent_prefix)) {
      return bad('agent_prefix');
    }
    agentPrefix = fields.agent_prefix;
  }
  let managedVersion: string | undefined;
  if (fields.managed_version !== undefined && fields.managed_version !== null) {
    const version = asText(fields.managed_version);
    if (!isExactSemver(version)) return bad('managed_version');
    managedVersion = version;
  }
  const config: BundleConfig = {
    schemaVersion: 1,
    displayName: fields.display_name,
    pluginId,
    marketplaceKey: key,
    marketplaceRepo: fields.marketplace_repo,
    agentPrefix,
    namespace: pluginId.slice(0, pluginId.indexOf('@')),
  };
  if (managedVersion !== undefined) config.managedVersion = managedVersion;
  return { status: 'valid', config };
}

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function parseBundleConfigText(text: string): BundleRead {
  let doc: unknown;
  try {
    doc = YAML.parse(text);
  } catch {
    return {
      status: 'invalid',
      field: 'schema_version',
      warning: refusalWarning('schema_version'),
    };
  }
  const top = record(doc);
  // Flow-style maps ({ ... }) are refused, as the hook reader cannot read them.
  if (/^marketplace:[ \t]*[{[]/m.test(text)) {
    return {
      status: 'invalid',
      field: 'marketplace.key',
      warning: refusalWarning('marketplace.key'),
    };
  }
  if (/^[ \t]+source:[ \t]*[{[]/m.test(text)) {
    return {
      status: 'invalid',
      field: 'marketplace.source.source',
      warning: refusalWarning('marketplace.source.source'),
    };
  }
  const market = record(top.marketplace);
  const source = record(market.source);
  return validateBundleFields({
    schema_version: top.schema_version,
    display_name: top.display_name,
    plugin_id: top.plugin_id,
    marketplace_key: market.key,
    marketplace_source: source.source,
    marketplace_repo: source.repo,
    agent_prefix: top.agent_prefix,
    managed_version: top.managed_version,
  });
}

export function readBundleConfig(projectRoot: string): BundleRead {
  let text: string;
  try {
    text = readFileSync(join(projectRoot, BUNDLE_CONFIG_PATH), 'utf8');
  } catch {
    return { status: 'absent' };
  }
  return parseBundleConfigText(text);
}

export function bundlePresent(projectRoot: string): boolean {
  return readBundleConfig(projectRoot).status !== 'absent';
}

/** The valid config, or undefined when the file is absent or refused. */
export function validBundleConfig(projectRoot: string): BundleConfig | undefined {
  const read = readBundleConfig(projectRoot);
  return read.status === 'valid' ? read.config : undefined;
}

/** The one warning for a refused file, or undefined. */
export function bundleConfigWarning(projectRoot: string): string | undefined {
  const read = readBundleConfig(projectRoot);
  return read.status === 'invalid' ? read.warning : undefined;
}

export function displayName(projectRoot: string): string {
  return validBundleConfig(projectRoot)?.displayName ?? DEFAULT_DISPLAY_NAME;
}

export function agentPrefix(projectRoot: string): string {
  return validBundleConfig(projectRoot)?.agentPrefix ?? DEFAULT_AGENT_PREFIX;
}

export function pluginNamespace(projectRoot: string): string {
  return validBundleConfig(projectRoot)?.namespace ?? DEFAULT_NAMESPACE;
}

export function managedVersion(projectRoot: string): string | undefined {
  return validBundleConfig(projectRoot)?.managedVersion;
}

export const DEFAULT_PLUGIN_IDENTITY: PluginIdentity = Object.freeze({
  pluginId: DEFAULT_PLUGIN_ID,
  marketplaceKey: DEFAULT_MARKETPLACE_KEY,
  marketplaceRepo: DEFAULT_MARKETPLACE_REPO,
});

export function pluginIdentity(projectRoot: string): PluginIdentity {
  const config = validBundleConfig(projectRoot);
  if (!config) return DEFAULT_PLUGIN_IDENTITY;
  return {
    pluginId: config.pluginId,
    marketplaceKey: config.marketplaceKey,
    marketplaceRepo: config.marketplaceRepo,
  };
}

/** Keeps only [a-z0-9-] so the link always stays under ~/.paqad-ai/bundles/. */
export function bundleSlug(pluginId: string): string {
  const slug = pluginId
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  return slug === '' ? 'bundle' : slug;
}

export function bundleLinkReference(pluginId: string): string {
  return `~/.paqad-ai/bundles/${bundleSlug(pluginId)}/current`;
}

/** The framework link this project uses: the bundle's own when bundle.yaml is valid. */
export function frameworkLinkReference(projectRoot: string): string {
  const config = validBundleConfig(projectRoot);
  return config ? bundleLinkReference(config.pluginId) : DEFAULT_FRAMEWORK_LINK;
}
