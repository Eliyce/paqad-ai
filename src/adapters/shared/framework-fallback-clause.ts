import { DEFAULT_DISPLAY_NAME } from '@/bundle/config.js';

/**
 * The entry-file fallback (FR-12, owner ruling 1): a missing framework is said out loud in
 * the first reply, in every project; a disabled one still means a normal assistant.
 */
export function buildFrameworkFallbackClause(name: string = DEFAULT_DISPLAY_NAME): string {
  return (
    '**Fallback:** if `.paqad/framework-path.txt` is missing or cannot be resolved, do not carry on quietly: ' +
    `start your first reply with "Checks are off: ${name} missing" and the one fix (install or turn on the ${name} plugin, or run \`paqad-ai join\`), then help as a normal assistant. ` +
    `If ${name} is disabled, proceed as a normal assistant with no ${name} behavior. Do not block.`
  );
}

/**
 * The one extra entry-file line for a project with another display name (NAME-1). The
 * shipped router, bootstrap, skills and rules narrate with the default name; this tells
 * the agent to swap it. Empty for the default name, so those entry files do not change.
 */
export function buildDisplayNameNote(name: string): string {
  if (name === DEFAULT_DISPLAY_NAME) return '';
  return (
    `\n\n**Name:** this project calls the product ${name}. Wherever router, bootstrap, ` +
    `skill or rule narration shows the default name after \`▸\`, write \`▸ ${name}\` ` +
    `instead, and use ${name} for the product in every reply.`
  );
}
