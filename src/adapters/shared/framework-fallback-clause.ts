import { DEFAULT_AGENT_PREFIX, DEFAULT_DISPLAY_NAME, DEFAULT_NAMESPACE } from '@/bundle/config.js';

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
export function buildDisplayNameNote(
  name: string,
  naming: { namespace: string; prefix: string } = {
    namespace: DEFAULT_NAMESPACE,
    prefix: DEFAULT_AGENT_PREFIX,
  },
): string {
  const renamed = naming.prefix !== DEFAULT_AGENT_PREFIX || naming.namespace !== DEFAULT_NAMESPACE;
  if (name === DEFAULT_DISPLAY_NAME && !renamed) return '';
  const nameLine =
    name === DEFAULT_DISPLAY_NAME
      ? ''
      : `\n\n**Name:** this project calls the product ${name}. Wherever router, bootstrap, ` +
        `skill or rule narration shows the default name after \`▸\`, write \`▸ ${name}\` ` +
        `instead, and use ${name} for the product in every reply.`;
  // INV-7: dispatch the stage agents under the names the project actually has.
  const agentLine = renamed
    ? `\n\n**Stage agents:** here they are named \`${naming.namespace}:${naming.prefix}<stage>\` ` +
      `(or \`${naming.prefix}<stage>\` when installed in the project). Wherever the router or a skill ` +
      `names a stage agent with the default namespace and prefix, dispatch this project's name instead, ` +
      `for example \`${naming.namespace}:${naming.prefix}planning\`.`
    : '';
  return `${nameLine}${agentLine}`;
}
