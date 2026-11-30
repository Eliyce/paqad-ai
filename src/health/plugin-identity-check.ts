import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { bundleMode, DEFAULT_PLUGIN_ID, pluginIdentity } from '@/bundle/index.js';
import { describeIdentityChange, pluginIdentityChanges } from '@/install/plugin-settings-keys.js';
import { installedPluginsPath, isPluginInstalled } from '@/health/plugin-install.js';
import type { HealthCheckResult } from '@/core/types/health.js';

function readSettings(projectRoot: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(
      readFileSync(join(projectRoot, '.claude', 'settings.json'), 'utf8'),
    );
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/**
 * Doctor rows for the plugin this project names (PID-3, FR-9, HINT-4 doctor line): which
 * plugin it looks for, what settings.json would change from, and checks off in hint mode.
 */
export function checkPluginIdentity(
  projectRoot: string,
  installedPath: string = installedPluginsPath(),
): HealthCheckResult[] {
  const identity = pluginIdentity(projectRoot);
  const rows: HealthCheckResult[] = [];
  const name = 'Plugin identity';
  if (bundleMode(projectRoot) === 'hint') {
    rows.push({
      name,
      status: 'warning',
      detail: `checks off: this project is managed by a product built on paqad (${identity.pluginId}), so this copy stands down.`,
      remediation: `Use the ${identity.pluginId} plugin in this project.`,
    });
  }
  const settings = readSettings(projectRoot);
  const changes = settings === null ? [] : pluginIdentityChanges(settings, identity);
  if (changes.length > 0) {
    rows.push({
      name,
      status: 'warning',
      detail: `.claude/settings.json ${changes.map(describeIdentityChange).join('; ')}`,
      remediation: 'Run paqad-ai join (or start a session) to apply the new values.',
    });
  }
  if (identity.pluginId !== DEFAULT_PLUGIN_ID) {
    const installed = isPluginInstalled(installedPath, identity.pluginId);
    rows.push({
      name,
      status: installed ? 'pass' : 'warning',
      detail: installed
        ? `${identity.pluginId} is installed`
        : `${identity.pluginId} is not installed`,
      ...(installed ? {} : { remediation: `Install the ${identity.pluginId} plugin.` }),
    });
  }
  return rows;
}
