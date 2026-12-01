import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** The made-up host product used in every bundling test (DEC-1). */
export const ACME_BUNDLE_YAML = [
  'schema_version: 1',
  'display_name: Acme',
  'plugin_id: acme@acme-market',
  'marketplace:',
  '  key: acme-market',
  '  source:',
  '    source: github',
  '    repo: acme-org/acme-plugin',
  'agent_prefix: acme-',
  'managed_version: 2.0.0',
  '',
].join('\n');

export function writeBundleYaml(projectRoot: string, text: string = ACME_BUNDLE_YAML): string {
  const dir = join(projectRoot, '.paqad', 'configs');
  mkdirSync(dir, { recursive: true });
  const path = join(dir, 'bundle.yaml');
  writeFileSync(path, text);
  return path;
}

export function acmeYamlWith(replace: Record<string, string | null>): string {
  let lines = ACME_BUNDLE_YAML.split('\n');
  for (const [key, value] of Object.entries(replace)) {
    const index = lines.findLastIndex((line) => line.trimStart().startsWith(`${key}:`));
    if (index === -1) {
      if (value !== null) lines.push(`${key}: ${value}`);
      continue;
    }
    const indent = /^\s*/.exec(lines[index]!)![0];
    if (value === null) lines = lines.filter((_, i) => i !== index);
    else lines[index] = `${indent}${key}: ${value}`;
  }
  return lines.join('\n');
}

/** A fake Claude Code plugin install: <home>/.claude/plugins/cache/<market>/<plugin>/<ver>. */
export function fakePluginRoot(
  home: string,
  pluginId = 'acme@acme-market',
  version = '1.0.0',
): string {
  const [plugin, market] = pluginId.split('@');
  const root = join(home, '.claude', 'plugins', 'cache', market!, plugin!, version);
  mkdirSync(join(root, '.claude-plugin'), { recursive: true });
  writeFileSync(join(root, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: plugin }));
  return root;
}
