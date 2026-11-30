import { readFileSync } from 'node:fs';

import { defineConfig, type Options } from 'tsup';

const pkg = JSON.parse(readFileSync('./package.json', 'utf8')) as { version: string };

const undeclaredEntries = new Set([
  'stage-evidence/usage-stop',
  'feature-evidence/read-surface',
  'health/heartbeat-files',
  'feature-evidence/housekeeping',
]);

const options = {
  entry: {
    index: 'src/index.ts',
    'cli/index': 'src/cli/index.ts',
    'rule-scripts/index': 'src/rule-scripts/index.ts',
    'kernel/gate': 'src/kernel/gate.ts',
    'stage-evidence/live-writer': 'src/stage-evidence/live-writer.ts',
    'stage-evidence/narration': 'src/stage-evidence/narration.ts',
    'stage-evidence/marker-parse': 'src/stage-evidence/marker-parse.ts',
    'rag-ledger/session': 'src/rag-ledger/session.ts',
    'core/team-config-report': 'src/core/team-config-report.ts',
    'update/last-update': 'src/update/last-update.ts',
    'feature-evidence/adoption': 'src/feature-evidence/adoption.ts',
    'feature-evidence/abandon': 'src/feature-evidence/abandon.ts',
    'session-ledger/disabled-audit': 'src/session-ledger/disabled-audit.ts',
    'context/tokenizer-cache': 'src/context/tokenizer-cache.ts',
    'session-ledger/project-ledger': 'src/session-ledger/project-ledger.ts',
    'pipeline/prompt-lane': 'src/pipeline/prompt-lane.ts',
    'pipeline/dirty-baseline': 'src/pipeline/dirty-baseline.ts',
    'planning/ticket-ref-detect': 'src/planning/ticket-ref-detect.ts',
    'hld/session': 'src/hld/session.ts',
    'rules-discovery/nudge': 'src/rules-discovery/nudge.ts',
    'delivery/commit-split': 'src/delivery/commit-split.ts',
    'stage-isolation/subagent-completion': 'src/stage-isolation/subagent-completion.ts',
    'feature-evidence/stage-ledger': 'src/feature-evidence/stage-ledger.ts',
    'stage-isolation/stage-handback': 'src/stage-isolation/stage-handback.ts',
    'onboarding/journey/agents': 'src/onboarding/journey/agents.ts',
    'stage-isolation/stage-brief': 'src/stage-isolation/stage-brief.ts',
    'stage-isolation/agent-availability': 'src/stage-isolation/agent-availability.ts',
    'stage-isolation/project-refresh': 'src/stage-isolation/project-refresh.ts',
    'update/update-policy': 'src/update/update-policy.ts',
    'stage-isolation/bash-write-guard': 'src/stage-isolation/bash-write-guard.ts',
    'stage-evidence/completion-deferred': 'src/stage-evidence/completion-deferred.ts',
    'stage-evidence/usage-stop': 'src/stage-evidence/usage-stop.ts',
    'hud/refresh': 'src/hud/refresh.ts',
    'background/refresh-context-lock': 'src/background/refresh-context-lock.ts',
    'cost/hook-cost': 'src/cost/hook-cost.ts',
    'plugin/manifest-build': 'src/plugin/manifest-build.ts',
    'feature-evidence/read-surface': 'src/feature-evidence/read-surface.ts',
    'health/heartbeat-files': 'src/health/heartbeat-files.ts',
    'feature-evidence/housekeeping': 'src/feature-evidence/housekeeping.ts',
  },
  format: ['esm'],
  sourcemap: false,
  clean: true,
  target: 'node22',
  splitting: true,
  shims: true,
  banner: {
    js: "import { createRequire as __paqadCreateRequire } from 'module'; const require = __paqadCreateRequire(import.meta.url);",
  },
  external: ['@huggingface/transformers', 'openai'],
  noExternal: [
    'ajv',
    'execa',
    'fast-glob',
    'pathe',
    'yaml',
    'handlebars',
    'chalk',
    '@inquirer/prompts',
    'commander',
    'ora',
    'gifenc',
    'minimatch',
  ],
  outDir: 'dist',
  define: {
    __PKG_VERSION__: JSON.stringify(pkg.version),
    __PKG_RELEASE_DATE__: JSON.stringify(new Date().toISOString().slice(0, 10)),
  },
} satisfies Options;

export default defineConfig({
  ...options,
  dts: {
    entry: Object.fromEntries(
      Object.entries(options.entry).filter(([name]) => !undeclaredEntries.has(name)),
    ),
  },
});
