import {
  DEFAULT_MARKETPLACE_KEY,
  DEFAULT_MARKETPLACE_REPO,
  DEFAULT_PLUGIN_IDENTITY,
  type PluginIdentity,
} from '@/bundle/config.js';

/** paqad's own marketplace; a project's identity comes from pluginIdentity() in src/bundle. */
export const PLUGIN_MARKETPLACE_REPO = DEFAULT_MARKETPLACE_REPO;
export const PLUGIN_MARKETPLACE_KEY = DEFAULT_MARKETPLACE_KEY;

export function pluginSettingsKeys(
  autoUpdate: boolean,
  identity: PluginIdentity = DEFAULT_PLUGIN_IDENTITY,
): {
  extraKnownMarketplaces: Record<string, unknown>;
  enabledPlugins: Record<string, boolean>;
} {
  return {
    extraKnownMarketplaces: {
      [identity.marketplaceKey]: {
        source: { source: 'github', repo: identity.marketplaceRepo },
        autoUpdate,
      },
    },
    enabledPlugins: { [identity.pluginId]: true },
  };
}

export interface PluginIdentityChange {
  field: 'plugin id' | 'marketplace repo';
  from: string;
  to: string;
}

/**
 * What changes when the project's identity replaces what settings.json holds (FR-9):
 * the old plugin id or marketplace repo, shown to the person before it is applied.
 */
export function pluginIdentityChanges(
  settings: Record<string, unknown>,
  identity: PluginIdentity,
): PluginIdentityChange[] {
  const changes: PluginIdentityChange[] = [];
  const enabled = settings.enabledPlugins;
  if (enabled && typeof enabled === 'object' && !Array.isArray(enabled)) {
    const known = [DEFAULT_PLUGIN_IDENTITY.pluginId, identity.pluginId];
    for (const id of Object.keys(enabled)) {
      if (id !== identity.pluginId && known.includes(id)) {
        changes.push({ field: 'plugin id', from: id, to: identity.pluginId });
      }
    }
  }
  const markets = settings.extraKnownMarketplaces;
  if (markets && typeof markets === 'object' && !Array.isArray(markets)) {
    const entry = (markets as Record<string, unknown>)[identity.marketplaceKey] as
      { source?: { repo?: unknown } } | undefined;
    const repo = entry?.source?.repo;
    if (typeof repo === 'string' && repo !== identity.marketplaceRepo) {
      changes.push({ field: 'marketplace repo', from: repo, to: identity.marketplaceRepo });
    }
  }
  return changes;
}

export function describeIdentityChange(change: PluginIdentityChange): string {
  return `${change.field} changes from ${change.from} to ${change.to}`;
}
