import { buildDecisionPauseContractBody } from './decision-pause-contract-writer.js';
import { buildNarrationContractBody } from './narration-contract-writer.js';

export const LOADED_INSTRUCTION_DIRS: readonly string[] = ['stack', 'design-system'];

function alwaysLoadList(): string {
  return LOADED_INSTRUCTION_DIRS.map((dir) => `- \`docs/instructions/${dir}\``).join('\n');
}

const BOOTSTRAP_HEADER =
  '<!-- managed by paqad-ai — generated from src/onboarding/agent-bootstrap-writer.ts; regenerate with `pnpm vitest run agent-bootstrap-writer -u`. Do not edit by hand. -->';

export function buildAgentBootstrapDocument(): string {
  return `${BOOTSTRAP_HEADER}

# Paqad Framework Bootstrap

This is the framework entry that every provider's lean entry file points to (it is reached by resolving \`.paqad/framework-path.txt\` to the paqad install directory and loading this file from there). It resolves ONE thing — whether paqad is enabled for this project — and, when it is, points you at the router. Work through it top to bottom before doing any repository work.

## 1. Enablement check — do this first

Decide whether paqad is enabled for this project BEFORE loading anything else. If a host gate has already told you the enablement verdict this turn (some hosts, like Claude Code, resolve it in a prompt-time hook and state it), trust that and skip to the matching branch below. Otherwise resolve \`paqad_enable\` yourself across these surfaces, highest precedence first (first match wins):

1. **\`PAQAD_DISABLED\` environment variable** — if set to \`1\`, \`true\`, \`yes\`, or \`on\` (case-insensitive), paqad is **OFF**, full stop. (Most hosts do not expose environment variables to you. If you cannot read it, move to the next surface.)
2. **\`PAQAD_ENABLE\` environment variable** — if set, it wins over the files below.
3. **\`.paqad/.config\`** (your git-ignored, dev-local file) — a \`paqad_enable=<value>\` line.
4. **\`.paqad/configs/paqad.yaml\`** (the tracked, team-shared file): its top-level \`enabled: <value>\` line.
5. **Nothing set anywhere ⇒ ON** (the default).

A value of \`false\`, \`0\`, \`no\`, or \`off\` (case-insensitive) means **OFF**. \`true\`/\`1\`/\`yes\`/\`on\`, or any unrecognized value, means **ON**.

**If paqad resolves to OFF:** stop here. Load no \`docs/instructions\`, no \`docs/modules\`, no rules, and no contracts; write no sentinel; add no paqad behavior. Just act as a normal assistant. Do not block, warn, or mention paqad.

## 2. When paqad is ON — load the router next

paqad is enabled, so load \`AGENT-ROUTER.md\` from this same install directory next and follow it top to bottom. That is where the rest of the flow lives: it routes the message to exactly one workflow, lists what to load for that workflow, defines the sentinel you write to confirm the load, and carries the paqad narration contract and the Decision Pause Contract. Nothing about that flow changes per host — the only host difference is the one conditional above (trust a host gate that already stated the verdict, otherwise probe it yourself).
`;
}

export function buildAgentRouterDocument(): string {
  return `${BOOTSTRAP_HEADER}

# Paqad Framework Router

You reach this file from the framework gate (\`AGENT-BOOTSTRAP.md\`) once enablement has resolved to **ON**. If you arrived here without resolving enablement, go back to the gate first — a disabled project must load none of this. Work through it top to bottom before doing any repository work.

## 1. Route first — pick one workflow, then load only what it needs

Before loading the project contract, decide what this message is. As your FIRST action, pick **exactly one** of these 14 workflows by intent, and narrate the pick in one \`**▸ paqad** ·\` line (see the narration contract):

1. **feature-development** — any change to code. This includes bug fixes, refactors, cleanups, and migrations; the name is just "development". Scope is every code change **except** a change confined to the \`docs/\` and \`.paqad/\` directories: a change that touches any other directory is feature-development even when it also edits files under \`docs/\` or \`.paqad/\`, and only a change made entirely within \`docs/\` and/or \`.paqad/\` is out of scope.
2. **project-question** — answer a question about the project. Check \`docs/\` first, then the code. No code change.
3. **documentation-update** — the "create documentation" foundation stage.
4. **module-documentation** — the "create module documentation" per-module stage.
5. **pentest** — a full security test (backed by **pentest-retest** for re-runs).
6. **design-test** — audit the UI against the design system (backed by **design-retest**).
7. **codebase-health** — audit the codebase for dead code, unused/risky packages, secrets, stale docs, and AI slop (backed by **health-retest** for re-runs).
8. **rules-analyze** — analyze which rules can become scripts (backed by **rules-generate**).
9. **root-cause-analysis** — post-incident analysis.
10. **site-map** — map the app's surfaces, navigation, and journeys and verify the map against the code (backed by **site-map-retest** for re-runs).
11. **discovery** — help shape an uncertain idea or a no-code improvement brief into a practical next step, through six stages (understand, investigate, refine, decide, check readiness, hand off). Its run files live under \`.paqad/ledger/delivery/\`. Not a factual question (that is project-question) and not a clear code change (that is feature-development).
12. **rules-discovery**: bring the project's rules and stack docs up to date: read the real stack, turn resolved decisions into rules, research the stack online, and propose a merged rule set for sign-off.
13. **onboarding** — "onboard paqad", "continue paqad onboarding" or "resume paqad onboarding": run the onboarding-journey skill, which loops \`paqad-ai onboarding next\`. While a journey is open (\`.paqad/onboarding/journey.json\` is not done), documentation-update, module-documentation, rules-discovery and rules-analyze requests fold under it.
14. **no workflow** — small talk or anything that is not one of the above. Load nothing, no RAG; just reply.

How to decide:

- **Read first, then decide.** If the prompt contains a URL or a ticket reference, read or fetch it first (web fetch, MCP, or \`gh\`), then route based on what it actually says — never from the shape of the link.
- **Any code change is feature-development**, however it is phrased.
- **An uncertain idea or a no-code refinement brief is discovery**, but keep a factual question in project-question and a clear code request in feature-development. Do not route to discovery on the words "research", "plan", or "delivery" alone — route on whether the idea still needs shaping.
- **Understand intent, not keywords.** "run a security review", "let's do a pentest", and "check the app for vulnerabilities" all mean pentest. Typos do not matter.
- **Correct a wrong label.** The hook's \`**▸ paqad** · routed to …\` line is a deterministic guess. If it names a different workflow than the one you picked, run \`paqad-ai route set <your pick>\` before any other tool call, so enforcement follows your route and not the hook's.
- **On Codex, check that paqad's hooks run.** On OpenAI Codex (CLI or app), paqad's hooks run only after the developer approves them, and again after every paqad release, also when no hook changed. When no paqad hook has fired this session (the session context has no line \`paqad <version> hooks are active in this Codex session.\`), paqad is installed but not enforcing anything: stop feature work, never say a stage was enforced, and ask the developer to approve paqad's hooks in \`/hooks\` (Codex CLI) or Settings > Hooks (Codex app), then start a new session.
- **Ask only when genuinely torn.** If two real workflows are equally likely, ask the user (via \`AskUserQuestion\` on Claude Code, inline on other hosts) and offer "no workflow".

Routing runs on **every** message, and it is stateful — it does not reset:

- **Switching pauses, it does not reset.** If a message routes to a different workflow, the current one is paused (its plan, frozen spec, lane, and stage progress stay on disk) and the new one is served. Say you are switching.
- **Resuming continues.** When the user returns ("continue", "back to the feature"), pop the paused workflow, re-read its saved plan, spec, and stage progress, and pick up at the exact stage it left. Do not re-plan or re-write the spec. For feature-development, reload the rules at this point.
- **New work is not a resume.** A fresh code request during a detour starts a **new** feature-development change (new plan and spec), separate from any paused one. If "continue" is ambiguous about which change it means, ask.

## 2. Load only what the routed workflow needs

Always load these and treat them as the canonical contract for documentation and implementation behavior:

${alwaysLoadList()}

**Rules load only for \`feature-development\` and \`rules-discovery\`.** When (and only when) you routed to one of those two, load the rules — artifact-first: when \`.paqad/context/session-context.md\` exists, read it as the rule contract (an always-resident manifest of EVERY rule plus the full text of the rules that apply to the files in play); load \`docs/instructions/rules\` in full ONLY when that artifact is missing. rules-discovery runs **no** rule-scripts at turn end. The other 12 outcomes load **no** rules and run **no** rule-scripts. On resume of a paused feature-development change, reload the rules at that point. Script-enforced rules still fire whether or not their text is loaded, so this deferral is safe.

**Loading the rules is required and recorded.** Reading the applicable rule text is not optional and not on trust: after you have read the "Loaded rule text" section, run \`paqad-ai rules load\` (it prints the full text of the rules that apply to your changed files and writes \`rules-loaded.json\` into the feature bundle). paqad **blocks your first source edit** until that record exists, and the completion check **fails** a feature-development change whose applicable rules were never loaded — the same way a missing plan or spec fails. If you began editing on a non-feature route, \`paqad-ai rules load\` still works (it reads the compiled rules directly), so run it and re-try the edit. The record attests that the rules were loaded and acknowledged, not that they were comprehended.

**RAG** (when \`rag_enabled\`): all 13 real workflows use retrieved context, scoped to the workflow; **no workflow** retrieves nothing.

When you work inside a specific module, also load that module's documentation under \`docs/modules/\` as those rules direct.

When you routed to **site-map**, load the app's authored map from \`docs/site-map/\` (its \`app-map.yaml\` and any \`journeys/\`) as documentation and build on it instead of starting over. The framework treats that stored map as documentation, so a project question about the app's surfaces or navigation can read it too. Load it only when it is present, so a project with the \`site_map\` flag off or no map yet has nothing to load.

### Workflow handling

- Interpret short Paqad workflow prompts such as \`create documentation\` as workflow invocations.
- Do not ask the user to choose a document type when a Paqad workflow already matches the request.
- Generate or update the canonical project documentation and registries defined by Paqad instead of defaulting to generic templates.
- A request to set up or change how this team names branches, writes commits, opens PRs, links tickets, or how strictly that is checked, is handled by the git-workflow skill, whatever workflow it routed to. Never edit .paqad/configs/git-workflow/ yourself.

## 3. Confirm the load (sentinel)

Once the gate's enablement check and the routing and loading above are complete, write the sentinel file the gate names with a JSON payload of \`{ "loaded_at": "<ISO timestamp>", "entry_file": "<the entry file you were given, e.g. CLAUDE.md>", "framework_version": "<resolved version>" }\`. On hosts that pass a session id that file is \`.paqad/.agent-entry-loaded.d/<session id>\`, and each session's SessionStart removes only its own file, so two sessions in one checkout never ungate each other; otherwise it is \`.paqad/.agent-entry-loaded\`. The sentinel is written after the rule-free load — "loaded" means routed and the always-load contract is in; it does not require rules, since rules are a feature-development-only load. On Claude Code the PreToolUse gate blocks Edit/Write/NotebookEdit until this sentinel exists; read-only tools stay available so you can finish the gate and this router first. Feature-development still loads its rules before the plan → spec → edit sequence, and the plan-and-spec-before-code gate is unchanged.

The sentinel is invalidated automatically if the entry file, \`.paqad/framework-path.txt\`, or any file under \`docs/instructions/\` changes mid-session — redo these steps when that happens.

---

${buildNarrationContractBody()}

---

${buildDecisionPauseContractBody()}
`;
}
