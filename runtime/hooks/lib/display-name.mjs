// The product name hooks show to people (NAME-1). It comes from .paqad/configs/bundle.yaml
// through the one hook reader; without the file it is "paqad". Logs and evidence keep
// the word paqad (NAME-3), so only person-facing text goes through here.
import { displayName } from './bundle-config.mjs';

let cached;

function projectRootGuess(env) {
  return env.CLAUDE_PROJECT_DIR || env.PAQAD_PROJECT_ROOT || process.cwd();
}

export function hookDisplayName(projectRoot = undefined, env = process.env) {
  if (projectRoot) return displayName(projectRoot);
  if (cached === undefined) {
    try {
      cached = displayName(projectRootGuess(env));
    } catch {
      cached = 'paqad';
    }
  }
  return cached;
}

export function resetHookDisplayNameCache() {
  cached = undefined;
}
