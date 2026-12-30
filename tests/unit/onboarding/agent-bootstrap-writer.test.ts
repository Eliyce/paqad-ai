import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  buildAgentBootstrapDocument,
  buildAgentRouterDocument,
} from '@/onboarding/agent-bootstrap-writer.js';
import { buildDecisionPauseContractBody } from '@/onboarding/decision-pause-contract-writer.js';
import { buildNarrationContractBody } from '@/onboarding/narration-contract-writer.js';
import { DECISION_PAUSE_UI_NOTES } from '@/adapters/shared/decision-pause-ui-shim.js';

const COMMITTED_BOOTSTRAP = resolve(process.cwd(), 'runtime/AGENT-BOOTSTRAP.md');
const COMMITTED_ROUTER = resolve(process.cwd(), 'runtime/AGENT-ROUTER.md');

describe('agent bootstrap gate document', () => {
  it('matches the committed runtime/AGENT-BOOTSTRAP.md (golden)', async () => {
    await expect(buildAgentBootstrapDocument()).toMatchFileSnapshot(COMMITTED_BOOTSTRAP);
  });

  it('encodes the exact enablement precedence + token set (no new read surface)', () => {
    const doc = buildAgentBootstrapDocument();
    expect(doc).toContain('PAQAD_DISABLED');
    expect(doc).toContain('PAQAD_ENABLE');
    expect(doc).toContain('`.paqad/.config`');
    expect(doc).toContain(
      '4. **`.paqad/configs/paqad.yaml`** (the tracked, team-shared file): its top-level `enabled: <value>` line.',
    );
    expect(doc).not.toContain('.config.app');
    expect(doc).toContain('⇒ ON');
    expect(doc).toContain('`false`, `0`, `no`, or `off`');
  });

  it('tells a disabled session to load nothing and behave as a normal assistant', () => {
    const doc = buildAgentBootstrapDocument();
    expect(doc).toMatch(/If paqad resolves to OFF:[\s\S]*Load no `docs\/instructions`/);
    expect(doc).toMatch(/no `docs\/modules`/);
    expect(doc).toMatch(/act as a normal assistant/);
  });

  it('resolves enablement FIRST, then points at the router (never before)', () => {
    const doc = buildAgentBootstrapDocument();
    const enablement = doc.indexOf('## 1. Enablement check');
    const routerPointer = doc.indexOf('## 2. When paqad is ON');
    expect(enablement).toBeGreaterThan(-1);
    expect(routerPointer).toBeGreaterThan(enablement);
    expect(doc).toContain('load `AGENT-ROUTER.md`');
  });

  it('is host-neutral: self-probe is the default, a host-told verdict is the exception (F7)', () => {
    const doc = buildAgentBootstrapDocument();
    expect(doc).toMatch(/If a host gate has already told you the enablement verdict/i);
    expect(doc).toMatch(/Otherwise resolve `paqad_enable` yourself/i);
  });

  it('is JUST the gate — the router/narration/decision-pause prose has moved out (AC-4)', () => {
    const doc = buildAgentBootstrapDocument();
    expect(doc).not.toContain('## 2. Route first');
    expect(doc).not.toContain('feature-development');
    expect(doc).not.toContain('# paqad narration contract');
    expect(doc).not.toContain('Marking feature-development stages');
    expect(doc).not.toContain('# Decision Pause Contract');
  });

  it('carries no hardcoded workflow count (AC-3)', () => {
    expect(buildAgentBootstrapDocument()).not.toContain('9 workflows');
  });
});

describe('agent router document', () => {
  it('matches the committed runtime/AGENT-ROUTER.md (golden)', async () => {
    await expect(buildAgentRouterDocument()).toMatchFileSnapshot(COMMITTED_ROUTER);
  });

  it('AC-29 FR-28: no router says Codex has no SubagentStart hook', () => {
    for (const doc of [buildAgentRouterDocument(), readFileSync(COMMITTED_ROUTER, 'utf8')]) {
      expect(doc).not.toContain('Codex has no SubagentStart hook');
      expect(doc).not.toContain('On Codex the stage agent loads them itself');
      expect(doc).toContain('On Codex the SubagentStart hook writes the same `started` row');
    }
    expect(buildAgentRouterDocument()).toBe(readFileSync(COMMITTED_ROUTER, 'utf8'));
  });

  it('AC-27 FR-30: the router tells the Codex agent to ask for hook approval when no hook fired', () => {
    for (const doc of [buildAgentRouterDocument(), readFileSync(COMMITTED_ROUTER, 'utf8')]) {
      expect(doc).toContain('`paqad <version> hooks are active in this Codex session.`');
      expect(doc).toContain('stop feature work, never say a stage was enforced');
      expect(doc).toContain(
        "ask the developer to approve paqad's hooks in `/hooks` (Codex CLI) or Settings > Hooks (Codex app)",
      );
    }
  });

  it('AC-19: the committed router carries the one-round wording and not the old sentence', () => {
    const committed = readFileSync(COMMITTED_ROUTER, 'utf8');
    expect(committed).toContain('Ask every pending packet for this change in one round');
    expect(committed).not.toContain('one at a time in creation order');
    expect(buildAgentRouterDocument()).not.toContain('one at a time in creation order');
  });

  it('states it is reached from the gate once enablement resolved ON', () => {
    const doc = buildAgentRouterDocument();
    expect(doc).toContain('# Paqad Framework Router');
    expect(doc).toMatch(/reach this file from the framework gate \(`AGENT-BOOTSTRAP\.md`\)/);
    expect(doc).toMatch(/enablement has resolved to \*\*ON\*\*/);
  });

  it('orders the steps: route → load → sentinel', () => {
    const doc = buildAgentRouterDocument();
    const route = doc.indexOf('## 1. Route first');
    const load = doc.indexOf('## 2. Load only what the routed workflow needs');
    const sentinel = doc.indexOf('## 3. Confirm the load');
    expect(route).toBeGreaterThan(-1);
    expect(load).toBeGreaterThan(route);
    expect(sentinel).toBeGreaterThan(load);
  });

  it('routes first: names the 11 workflows and the read-first / ask-if-torn rules', () => {
    const doc = buildAgentRouterDocument();
    const route = doc.slice(
      doc.indexOf('## 1. Route first'),
      doc.indexOf('## 2. Load only what the routed workflow needs'),
    );
    for (const workflow of [
      'feature-development',
      'project-question',
      'documentation-update',
      'module-documentation',
      'pentest',
      'design-test',
      'codebase-health',
      'rules-analyze',
      'root-cause-analysis',
      'site-map',
      'rules-discovery',
      'no workflow',
    ]) {
      expect(route).toContain(workflow);
    }
    expect(route).toContain('Any code change is feature-development');
    expect(route).toMatch(/read or fetch it first/i);
    expect(route).toContain('AskUserQuestion');
    expect(route).toContain('Switching pauses');
    expect(route).toContain('New work is not a resume');
  });

  it('always-loads stack/design-system, not workflows, and gates rules to feature-development', () => {
    const doc = buildAgentRouterDocument();
    const loadSection = doc.slice(
      doc.indexOf('## 2. Load only what the routed workflow needs'),
      doc.indexOf('### Workflow handling'),
    );
    expect(loadSection).toContain('`docs/instructions/stack`');
    expect(loadSection).toContain('`docs/instructions/design-system`');
    expect(loadSection).not.toContain('docs/instructions/workflows');
    expect(loadSection).toContain(
      'Rules load only for `feature-development` and `rules-discovery`',
    );
    expect(loadSection).toContain('`docs/instructions/rules`');
    expect(loadSection).toContain('run **no** rule-scripts');
  });

  it('loads docs/site-map/ as documentation on the site-map route (ART-10)', () => {
    const doc = buildAgentRouterDocument();
    const loadSection = doc.slice(
      doc.indexOf('## 2. Load only what the routed workflow needs'),
      doc.indexOf('### Workflow handling'),
    );
    expect(loadSection).toContain('`docs/site-map/`');
    expect(loadSection).toMatch(/routed to \*\*site-map\*\*/);
    expect(loadSection).toContain('build on it');
    expect(loadSection).toMatch(/only when it is present/i);
  });

  it('preserves the workflow-handling trigger (create documentation / feature workflows)', () => {
    const doc = buildAgentRouterDocument();
    expect(doc).toContain('### Workflow handling');
    expect(doc).toContain('`create documentation`');
    expect(doc).toContain(
      'Do not ask the user to choose a document type when a Paqad workflow already matches the request.',
    );
  });

  it('confirms the load with the unchanged sentinel payload + invalidation triggers', () => {
    const doc = buildAgentRouterDocument();
    expect(doc).toContain('## 3. Confirm the load (sentinel)');
    expect(doc).toContain('.paqad/.agent-entry-loaded');
    expect(doc).toContain('`.paqad/.agent-entry-loaded.d/<session id>`');
    expect(doc).toMatch(/SessionStart removes only its own file/);
    expect(doc).toContain('"loaded_at"');
    expect(doc).toContain('"entry_file"');
    expect(doc).toContain('"framework_version"');
    expect(doc).toMatch(/invalidated automatically if the entry file/);
  });

  it('carries the FULL narration contract inline', () => {
    const doc = buildAgentRouterDocument();
    expect(doc).toContain(buildNarrationContractBody());
    expect(doc).toContain('# paqad narration contract');
    expect(doc).toContain('## Plain-English translations');
  });

  it('carries the FULL decision-pause contract inline, incl. the per-adapter table', () => {
    const doc = buildAgentRouterDocument();
    expect(doc).toContain(buildDecisionPauseContractBody());
    expect(doc).toContain('# Decision Pause Contract');
    expect(doc).toContain('## Per-adapter UI');
  });

  it('keeps the Claude tray instruction (AskUserQuestion row) reachable', () => {
    const doc = buildAgentRouterDocument();
    expect(doc).toContain(DECISION_PAUSE_UI_NOTES['claude-code']);
    expect(DECISION_PAUSE_UI_NOTES['claude-code']).toContain('AskUserQuestion');
    expect(doc).toContain('Adapter:');
  });
});

describe('agent router document · rules discovery', () => {
  it('AC-4: lists 14 workflows with the rules-discovery and onboarding lines and says the other 12 load no rules', () => {
    for (const doc of [buildAgentRouterDocument(), readFileSync(COMMITTED_ROUTER, 'utf8')]) {
      expect(doc).toContain('pick **exactly one** of these 14 workflows');
      expect(doc).toContain('13. **onboarding**');
      expect(doc).toContain(
        "**rules-discovery**: bring the project's rules and stack docs up to date: read the real stack, turn resolved decisions into rules, research the stack online, and propose a merged rule set for sign-off.",
      );
      expect(doc).toContain('The other 12 outcomes load **no** rules');
    }
  });
});

describe('the Codex trust sentence in the router', () => {
  const routers = () => [buildAgentRouterDocument(), readFileSync(COMMITTED_ROUTER, 'utf8')];

  it('AC-1: says Codex asks again after every paqad release', () => {
    for (const router of routers()) {
      expect(router).toContain('and again after every paqad release');
      expect(router).not.toContain('after a release that changes a hook');
    }
  });

  it('AC-2: keeps the missing active line, both approval places and the stop, and never says the checks are on before approval', () => {
    for (const router of routers()) {
      const bullet = router
        .split('\n')
        .find((line) => line.startsWith("- **On Codex, check that paqad's hooks run.**"))!;
      expect(bullet).toContain('`paqad <version> hooks are active in this Codex session.`');
      expect(bullet).toContain('`/hooks` (Codex CLI) or Settings > Hooks (Codex app)');
      expect(bullet).toContain('installed but not enforcing anything: stop feature work');
      expect(bullet).toContain('never say a stage was enforced');
      expect(bullet).toContain('then start a new session');
      expect(bullet).not.toMatch(
        /\b(harmless|bypass|skip the review|already enforced|still enforced)\b/i,
      );
      expect(bullet).not.toMatch(/\d+\.\d+/);
    }
  });
});
