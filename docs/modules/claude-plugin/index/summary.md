# Claude Plugin

> **Layer:** `agent-workflows` &nbsp;·&nbsp; **Confidence:** `medium` &nbsp;·&nbsp; **Slug:** `claude-plugin`

## Purpose

There is one `paqad` Claude plugin. It works in Claude Code, Cowork and claude.ai chat. It
carries the hooks, stage agents and HUD mod that make paqad work in Claude Code, and
it carries the skills a team uses: the developer skills and the product-owner discovery skills.
Release pushes the assembled plugin tree to `Eliyce/paqad-claude-plugin`.

The plugin runs in two ways: installed through `/plugin` (a teammate accepts the offer that the
project's committed `.claude/settings.json` makes), or deployed by an organization. No paqad code
clones the plugin repo. A cloud session uses the npm package from its setup commands instead.

## What the plugin ships

18 skills, all under `runtime/claude-plugin/skills/`, each invoked as `/paqad:<name>`.

- Developer skills, written by hand: `onboard`, `join`, `dashboard`. `onboard` runs the
  staged onboarding journey (`paqad-ai onboarding next` in a loop) and the HUD mod shows its
  progress card; the plugin also ships the five `paqad-onboarding-*` agents the journey dispatches.
  They are 5 of the 17 agents in `runtime/claude-plugin/agents/`: 6 stage agents, 2 High Table agents, 3 rating
  agents, the choice finder (`paqad-choice-finder`) and these 5.
- Product-owner discovery skills, generated from `plugins/discovery`: `start`, `discover`,
  `ask`, `refine-ticket`, `size-work`, `plan-sprint`, `get-connected`, `understand-idea`,
  `ground-in-project`, `shape-idea`, `decide-together`, `write-tickets`, `check-tickets`,
  `post-tickets`, `copy-docs`.

Inside this plugin the discovery skills use short names (`ask`, not `paqad-ask`), because the
plugin already puts them under `paqad:`. The source folders in `plugins/discovery/skills/` keep
their own names (for example `front-door` builds to `start`, `product-discovery` to `discover`,
`ask-project` to `ask`).

The `discover` journey can ground an idea on Jira as well as the code: it reads the repository
first and the tracker second, and reads the tracker alone when no repository is readable. Jira
reads stay inside tight limits on epics and tickets. It can post new tickets under an existing
Jira epic, which it never changes. The glossary also learns terms from the tickets it reads, and
replies follow the language the person writes in. `ask`, `refine-ticket`, `size-work` and
`plan-sprint` do not read Jira this way.

The Systems setting (or a `paqad systems:` block in the Project instructions) lists each
system's Jira, Confluence, SharePoint, Google Drive and GitHub links; paqad never stores or
writes it. Anyone with both this plugin and the discovery plugin pastes the same Systems list in
each. `copy-docs` copies `docs/modules` to a doc store the person picks, one stamped page per doc.

The discovery skills ship only in the plugin. The npm package leaves them out (the `files`
list in `package.json` excludes each generated skill folder), so npm users get the three
developer skills only. There is no root `bin/`: the launcher lives in `dist/` and
`runtime/claude-plugin/bin/`.

## What the assembled plugin holds

`scripts/assemble-plugin.mjs` copies the paths in `PLUGIN_TREE` and leaves out source maps, the
mod's tests, `dist/plugin` and every `.d.ts` under `dist/`. The mod's own
`runtime/claude-plugin/mod/types/index.d.ts` stays.

The plugin's `package.json` is generated and is not the npm one. It holds only the keys in
`PLUGIN_PACKAGE_KEYS`: `name`, `version`, `description`, `type`, `license`, `exports` and
`paqadEngines`. If you add a field that runtime code reads from `package.json`, add it to
`PLUGIN_PACKAGE_KEYS` too, or the plugin ships without it.

- `exports` stays because shipped skill scripts import `paqad-ai` and `paqad-ai/rule-scripts`
  through it. It comes from the repository `package.json` with each `types` condition dropped.
  Assembly fails before it clears the output folder if a target would not ship.
- `paqadEngines` holds the exact installed versions of `@huggingface/transformers` and `openai`,
  read from `node_modules`, so assembly needs dependencies installed. A missing engine or a version
  that is not exact `x.y.z` fails assembly. The runtime installs these versions on demand; see
  [Embedding Providers](../../hybrid-rag/features/embedding-providers/technical.md).

`scripts/check-plugin-tree.mjs` checks an assembled tree, including both `exports` imports, and
CI runs it on every pull request and every push to `main`.

## How the discovery skills are built

The source is `plugins/discovery`. Its builder is `plugins/discovery/build/build.py`
(Python 3.9 or newer, standard library only). Two flags matter here:

- `--host-labels keep` leaves the host label at the start of each description and the
  `compatibility` line in place. The paqad plugin uses this. The default, `strip`, removes them
  for the other hosts.
- `--version` sets the version. Without it the build reads the version from the repository
  `package.json`.
- `--target paqad|discovery` picks the skill set. `paqad` builds all 15 skills, including
  `refine-ticket`, `size-work` and `plan-sprint`, for this plugin. `discovery` (the default) builds
  the separately published discovery plugin with only discover, its step skills, ask and `start`,
  whose front door then routes only to ask and discover.

The discovery target is published on every release by the `publish-discovery-plugin` job to a
second repository, `Eliyce/paqad-product-discovery-plugin`, for Claude and Codex. Its manifests
are named `paqad` with the display name "paqad discovery", so it must not be installed next to
this plugin; `paqad-ai doctor` fails when both are installed. The ChatGPT directory package keeps
every skill and its own name.

Run `pnpm build:discovery` (which runs `scripts/build-discovery.mjs`, passing `--target paqad`). It builds the skills,
then replaces the generated skill folders in `runtime/claude-plugin/skills/` and leaves
`onboard`, `join` and `dashboard` alone. The generated skills are committed.

Run it whenever you change anything under `plugins/discovery` that a skill uses. CI rebuilds
the skills in the `discovery-plugin` job and fails if `runtime/claude-plugin/skills` differs
from the fresh build. The fix is the same command: run `pnpm build:discovery` and commit
`runtime/claude-plugin/skills`. A version bump in `package.json` alone causes no drift.

## Skill frontmatter rules

Every skill in the plugin uses only these six frontmatter keys: `name`, `description`,
`license`, `compatibility`, `metadata`, `allowed-tools`.

Each description starts with one of two prefixes, and the prefix fixes the `compatibility`
value:

| Description starts with | `compatibility` must be |
| --- | --- |
| `Chat and Claude Code: ` | `claude.ai chat, Cowork or Claude Code; reads project docs and code through a connector, uploaded files or the open folder` |
| `Claude Code: ` | `Claude Code with a project folder open (needs a shell)` |

The discovery skills use the first. `onboard`, `join` and `dashboard` need a shell, so they use
the second.

`scripts/check-plugin-skills.mjs` checks these rules over `runtime/claude-plugin/skills` and
`plugins/discovery/skills`, and checks that nothing points at a root `bin/`. It runs as part of
`scripts/validate-plugin.mjs` (`pnpm plugin:validate`), which runs in the static CI checks.

## What the HUD mod touches

The mod binds to the first folder above the session's folder that holds
`.paqad/framework-path.txt`, stops before the home folder, and binds again when the session's
folder changes (see the Claude Code adapter docs for the rule and the stand-down reasons).

The HUD mod (`runtime/claude-plugin/mod/`) writes every value the plugin directory checks at the
call, so a static reader sees it:

- It writes two files, `${root}/.paqad/session/hud/${safeSessionId(id)}.live` (the heartbeat) and
  `.last-block.json` (the answered mark), with the folder and file type as fixed text. The root's
  trailing separator is dropped once when the session binds, and a root of `/` stays `/`.
  `heartbeatPath` and `lastBlockPath` in `model.ts` stay for the reads and the tests.
- It starts two programs, each with its argv written at the call and the 15 s timeout:
  - `recordOverride`'s `[program, 'rules', 'override', ...args]`, only after a person
    picks Allow once: once for the override and once more with `--outcome` after the retried edit
    returns. When `program` does not exist nothing starts and the edit stays blocked.
  - `pollCi`'s `[program, 'delivery-link', 'refresh', '--session', <id>,
    '--project-root', <root>, '--min-age-seconds', <delay>]`. In both, `program` is only the
    plugin's own `runtime/claude-plugin/bin/paqad-ai` under `$.plugin.root` (`pluginProgramPath`;
    the `paqad-ai.cmd` form on a Windows root), so a repository cannot shadow it on PATH. When that
    file does not exist the watch stops and runs nothing. No value comes from the snapshot, branch name
    or PR title. A failure in `watchAfterPush` is caught inside it, so it never fails or re-runs
    the push. It runs only while the
    snapshot shows an open PR whose CI is pending (`ciWatchHead`). `nextCiPoll` in
    `paqad-cli.ts` sets the schedule: every 30 s with no back-off, and none after 60 min; one
    timer and one run at a time. The watch stops on pass, fail, closed or merged, after two gh
    failures in a row (`pauseReason`), or when the session restarts unbound. A watch that stops
    without an answer adds `CI updates paused: <reason>` to the gap line, with `time limit`,
    `offline` or `signed out`, and a Bash `git push` in this session or a pending CI on a newer PR
    head starts it again. It is
    always on, with no setting.
- Before a change opens on the feature route, it draws the same card with the headline
  `Paqad Getting Ready` and every stage grey, or one line in the terminal. See
  [the HUD contract](../../../instructions/design-system/hud.md).
- It draws finished stages green: bars in `pass`, labels in `passText` with a check, and a
  green `✓` on the terminal. When the last mandatory stage ends while the HUD watches
  (`settledChange`, first seen within `SETTLE_WINDOW_MS` of its end, kept per change in the
  `settleSeen` atom), the strip glows once for 2 s, the one Motion exception in
  [hud.md](../../../instructions/design-system/hud.md). The rail ends at CI: merging is the
  owner's, so there is no Merge node and no merged note.
- It shows live subagents. `agents.ts` keeps the pure parts: the working agents of
  `$.agent.list()` (`runningAgents`), the `Subagent: <description>` title, one activity line per
  `session.append` row or `tool.call` that carries an `agentId` (`activityLine`, `toolLine`),
  at most two kept newest first (`pushActivity`), and the ids that left the list
  (`finishedSince`). `register.tsx` syncs the list on the 1.5 s ticker into `LiveState.agents`
  and keeps the finished ids per change in the `agentsFinished` atom, so the count covers the
  current change only. `Waiting for your answer` still wins, and `headline.ts` falls back to the
  snapshot headline when nothing runs.
- It adds a Decisions tab, last in the Ledger, that shows every choice of the change in one of four
  groups, in this order: not recorded, being rated, waiting for you, decided. Each heading has its
  count, and an empty group has no heading. On Claude Code Desktop the band has a button with the same counts, such as
  `Decisions: 9 decided, 1 being rated, 2 waiting, 1 not recorded`. It opens the tab.
  `decision-counts.ts` counts once for the band, the tab, the Record tab, the terminal list and `/paqad decisions`.
  Only a question that waits for a person says `Waiting for your answer` and plays the sound. With
  auto off, a question with rating steps left is also shown as being rated.
  A decided row adds `(early answer, person not proven)` after the chosen option when the answer was
  given early outside Approvals. Its right word is then `Recorded as human`, never `A person`.
- The tab reads these lists from the snapshot: `rating`, `pending`, `resolved_rows` with the `resolved` count,
  `not_recorded`, `no_choices` and `elsewhere`. A snapshot from an older version has no `rating` and no
  `not_recorded`, and shows its waiting and decided groups. The decision rows are built
  in `src/hud/decision-rows.ts`, which adds the five recorded answers up again and marks a stored
  score that does not match. The full packet stays out of the snapshot: `decisions-tab.ts` reads one
  packet with `readText` when a row opens. Stars are the lowest lens, drawn by `stars(score)` in
  `strip.ts` as one plain `Svg` with alt text and never inside a Button. `decision-lenses.ts` holds
  the lens names and check texts only, and a test keeps them equal to the scoring lenses. With six
  tabs the High Table label reads `Table`. The Record tab says `AI decided <id>` or `<id> answered`.
- It draws a small card above a rated `AskUserQuestion`. The mod runs `paqad-ai decision check` and
  draws the `card` lines of the printed block, so the scoring is never copied into the plugin. The
  card has `Compare`, which opens the Decisions tab on that decision, and `All reasons`, which opens
  the tab. It is dropped when the evidence rows leave under 12 rows (terminal) or 48 rows (Desktop
  and VS Code) of room. The `preview` field of the question tool is not used.
- It shows each stage's run on the full lane: one footnote line in the Ledger with the recipe, the
  report and the turns, such as `review · proven · DONE · 44 turns`. The words and tones are in
  [hud.md](../../../instructions/design-system/hud.md).
- It draws the Desktop strip with fixed High Table (150 px) and Delivery (190 px) sections that
  hide on narrow bands, a two-line Delivery cell with the line figures from `ship.diff`, and a
  Sign-off stage between Spec and Build when `snapshot.signoff` is set, with a Check, View or
  Copy design button. The layout and words are in
  [hud.md](../../../instructions/design-system/hud.md).
- It keeps the headline on one line: `fitLine` in `shell.ts` cuts it with `…` to the band
  width on both surfaces.
- It never answers a permission check of its own. Allow once lives in a `tool.call` hook on Edit,
  Write and NotebookEdit, registered after the unmatched `tool.call` hook: when the call comes back
  denied (`deny` or `isError`) and a fresh paqad stop names this `tool_use_id`, it asks the rule
  stop question and, after a recorded override, runs the same call once more so paqad's gate can
  answer `ask` for it. It registers no `tool.check` hook. The flow is in
  [rule-override technical](../../feature-evidence/features/rule-override/technical.md).
- It plays the chime as `$.audio.play({ base64: chimeBase64(), mime: 'audio/wav' })` through one
  `playChime`, so the clip is bytes and never a URL.
- It registers `/paqad`, then `/paqad-hud`, as two literal calls, answers each with its own
  literal `command.run` hook, and matches the task-list tool as `'mcp__ccd_turn__update_plan'`
  (equal to `UPDATE_PLAN_TOOL`).
- It never declares a name spelled like a hook parameter (`$`, `e` or `next`) anywhere else in
  the mod file, and a function takes `e` or `next` only when it is passed straight to `on(...)`
  or `.catch(...)`. The directory reads those names as hook parameters wherever they appear.
- It registers no `tool.check` hook. The plugin directory accepts a `tool.check` hook only when it
  passes Claude Code's answer on without reading it, so the HUD does not show `Waiting for your
  answer` for Claude Code's own permission dialog, and Allow once records `still-blocked` for any
  denied retry. `register-directory-shape.test.ts` still checks any future `tool.check` hook
  against the directory's rules (the event only read as a member or handed whole to a call, `next(e)`
  only in a return or one `const`, and the answer written in the return itself), and the names rule
  above.
  `register.tsx` uses other names, and a scan of the parsed source test guards the rule.

`tests/unit/plugin/mod/mod-source.test.ts` guards each of these on the source text.

### Review bands

The journey band model and card body are generalised: they draw the onboarding view and the
security and design review views, taking the identity word, the eight labels, the continue words
and the resume prompt from the view. Onboarding views carry no word and keep their defaults. The
workflow band words for the routes `pentest` and `design-test` read Security review and Design
review. See `docs/instructions/design-system/hud.md`, Review bands.

## Reaching every user

- The discovery plugin is named `paqad-discovery`; its commands are `/paqad-discovery:*`. The clash check reads the name from the installed manifest, and its fix says to update or remove the clashing copy.
- The mod binds on the first `prompt.submit` or `turn.start` since `/resume`, `/clear` and `/branch` fire no `session.start`; a new session id rebinds it. Desktop is learned from the first event carrying surface `desktop`.
- Cloud sessions never draw mods (Claude Code docs), so the HUD stays off there by design. One shared plain line explains it and is used by the prompt gate, doctor and the mod's remote stand-down.
- An `installed_plugins.json` of an unknown shape is reported as an unknown format, not as missing.

## The OpenAI plugin for Codex

The same repo also builds paqad for OpenAI Codex, for Codex CLI and the Codex desktop app (not
ChatGPT web). `node scripts/assemble-plugin.mjs <out> --host openai` builds it, and the release
job pushes it to `Eliyce/paqad-openai-plugin`. Nobody edits that repo by hand.

### Install it

1. Use Codex 0.147.0 or later. On an older Codex the plugin's hooks never load, so paqad cannot
   warn you; it simply does nothing.
2. Run `codex plugin marketplace add Eliyce/paqad-openai-plugin`, then install **paqad** from the
   Plugins list.
3. Trust paqad's hooks: `/hooks` in Codex CLI, or Settings > Hooks in the Codex app. Until you do,
   Codex skips every paqad hook, SessionStart included, so paqad is installed but not enforcing
   anything. In the app, the plugin is turned on per project with
   `[plugins."paqad@eliyce"] enabled = true` in `.codex/config.toml`.
4. Trust the project too. Codex reads `.codex/agents` only in a trusted project; in an untrusted
   project the paqad stage agents are not found.

Codex asks each developer to trust paqad's hooks after the install, and again after every paqad
release, also when no hook changed. This was seen on Codex CLI 0.180.0-alpha.5.1, which keeps one
fingerprint of the whole installed plugin folder, so a change to any file in it asks again. Other
Codex versions, stable 0.178 included, were not tested. Each release still says whether a hook, or
a script a hook runs, changed. Codex can also refresh the marketplace by itself at startup, so the
question can come without a manual upgrade. The plugin README and the router say so, because
untrusted hooks cannot speak: when the session has no `paqad <version> hooks are active in this Codex
session.` line, the agent stops feature work and asks you to trust the hooks.
The router (`AGENT-ROUTER.md`, loaded through the `AGENTS.md` entry chain) carries the rule for Codex: with no such line, the agent never
claims a stage was enforced, asks you to approve paqad's hooks in `/hooks` (CLI) or Settings >
Hooks (app), and asks you to start a new session.

### What differs from the Claude plugin

- No HUD: `runtime/claude-plugin/mod/` is left out, and there is no `.claude-plugin/`.
- The manifest is a root `plugin.json` with the Agent Plugins `$schema`; skills sit at root
  `skills/` (a copy of `runtime/claude-plugin/skills`); the marketplace is
  `.agents/plugins/marketplace.json` (marketplace `eliyce`, plugin `paqad`, authentication
  `ON_USE`).
- `hooks/hooks.json` is generated at assembly from the codex-cli hook chain with
  `${PLUGIN_ROOT}`, and each hook also carries a `commandWindows` with `%PLUGIN_ROOT%`. The Windows
  commands ship but are not tested by hand.
- Codex plugins cannot carry agents, so the plugin's SessionStart writes the 17 paqad agents
  into `.codex/agents/paqad-*.toml` and their recipes into `.agents/skills/paqad-*-recipe/`,
  both git-ignored, in any project set up for paqad (onboarded by any route, or with an
  onboarding journey in progress). It says once to restart Codex when it first writes them. In a
  project not set up, it writes nothing and adds one line pointing at `paqad-ai onboard`.
- On Codex the edit limit of `paqad-choice-finder` is only an instruction. A Codex agent file carries
  no tool list, so nothing stops it from editing a file with `apply_patch`. The write guard looks at
  shell commands only. In Claude Code its tools are Read, Grep, Glob and Bash. Everywhere, paqad's own
  commands refuse it when it tries to answer, rate, improve, check or overrule a decision, run auto or freeze the spec.
- Codex does not put the plugin's launcher on PATH. When `paqad-ai` does not resolve,
  SessionStart says once per session how to run it from the plugin, and each agent file carries
  the same command.
- When a project also has the npm route's `.codex/hooks.json`, the plugin takes over: it removes
  paqad's entries from that file, keeps every other entry, and claims the session. An entry counts
  as paqad's only when it runs a known paqad hook file inside a `hooks/` folder, so a script of your
  own, such as `paqad-notify.mjs`, stays.
- The plugin's background update runs `paqad-ai update --silent --codex-plugin`. The hidden
  `--codex-plugin` option stops the update writing `.codex/hooks.json`, so the update and the
  plugin's clean-up do not undo each other on every session.
- A same-version `~/.paqad-ai/current` link that still points at a live runtime is left alone.

### Codex facts paqad relies on (read 2026-11-27)

The root `plugin.json` must carry the exact `$schema`
`https://agent-plugins.org/schemas/1.0.0/plugin.schema.json`, must not be a symlink, and unknown
root keys are dropped silently; skills always come from root `skills/`; hooks default to
`hooks/hooks.json`; Codex sets `PLUGIN_ROOT` and `CLAUDE_PLUGIN_ROOT` and leaves `${PLUGIN_ROOT}`
to the shell (`cmd /C` on Windows, hence `commandWindows`); hooks run only once trusted, and the
trust hash covers the plugin content; agents load from `.codex/agents` in a trusted project;
SubagentStart passes the agent's TOML `name` as `agent_type`, and shell tools reach hooks as
`Bash`. The hands-on results live in the
[Codex harness](../openai-plugin-codex-harness.md), with the helper tools each Codex tool set has.
Codex stage-agent proof is not yet confirmed by hand: rows H-9 and H-10 are still open.

## Plugin options

The manifest declares two `userConfig` options, `openai_api_key` and `cohere_api_key`, each a
`string` with `sensitive: true` and `required: false`, built in `buildPluginManifest` only. Claude
Code keeps them in the system credential store and passes them to hook processes as
`CLAUDE_PLUGIN_OPTION_OPENAI_API_KEY` and `CLAUDE_PLUGIN_OPTION_COHERE_API_KEY`. paqad takes the
first non-empty value of the plugin option, the environment variable and the project file
(`getProjectSecret` and `pluginOptionOrEnv` in `src/rag/secrets.ts`; for Cohere the last source is
the reranking config's `api_key`), so an option left empty falls through. Commands Claude runs
through Bash get no plugin options, which is why the environment and file sources stay.

## Publishing

Release assembles the plugin and pushes it to `Eliyce/paqad-claude-plugin` with the
`PAQAD_PLUGIN_PUSH_TOKEN` secret. See [RELEASE-WORKFLOW.md](../../../RELEASE-WORKFLOW.md).

The `publish-openai-plugin` job (Publish the OpenAI plugin) assembles the tree with
`--host openai`, checks it, and pushes it and the `v<version>` tag to
`Eliyce/paqad-openai-plugin` with the same token. It depends only on the release job, so a failure
there never blocks the other plugins, and a re-run at an existing tag is safe. `plugin-in-sync`
and the daily Plugin sync check run `release-sync.mjs openai-check`. A bad release is fixed
forward with a new release; tags are never moved or deleted.

Owner steps before the first release that carries the OpenAI plugin: create
`Eliyce/paqad-openai-plugin`, give `PAQAD_PLUGIN_PUSH_TOKEN` contents write on it, and protect
`main` and the tags so only the release job pushes, because git marketplaces auto-upgrade every
developer who trusted paqad. Until the repo and the token exist, the job fails with the token
message only.

## Sources

- `src/plugin`, `runtime/claude-plugin`, `plugins/discovery`
- `scripts/assemble-plugin.mjs`, `scripts/check-plugin-tree.mjs`, `scripts/build-plugin-manifest.mjs`,
  `scripts/validate-plugin.mjs`, `scripts/test-plugin.mjs`
- `scripts/build-discovery.mjs`, `scripts/check-plugin-skills.mjs`, `scripts/release-sync.mjs`
- `runtime/hooks/plugin-session-start.mjs`, `src/stage-isolation/project-refresh.ts`

## Read surface, heartbeat and estimate band (S1, S2, S6, S7)

- The band (`runtime/claude-plugin/mod/`) reads only the published read files (`hud-snapshot`, `heartbeat`, `estimate`, `stage-evidence`, `cost`) whose schemas live in `runtime/schemas/read-surface/` (generated by `scripts/build-read-surface-schemas.mjs`, reader rules in `READER-RULES.md`). Why: other tools may read the same files, so the contract is a schema, not the plugin's code.
- The plugin's 60 s beat refreshes `written_at` but keeps the `pid`, `boot_id` and `host_id` the hooks wrote (`runtime/hooks/lib/hud-heartbeat.mjs`), because the plugin engine exposes no process id. The heartbeat is written even while the band is hidden, so liveness never depends on display.
- Before a full lane the band shows the estimate (time and cost range) when enough past changes exist.
- `scripts/assemble-plugin.mjs` ships the schemas; `scripts/marketplace-entry.mjs` builds an opt-in marketplace entry that stays inert until the repository variable is set (MKT, see `docs/RELEASE-WORKFLOW.md`). See [`docs/local-status-and-resume/REQUIREMENTS.md`](../../../local-status-and-resume/REQUIREMENTS.md) for the requirement ids.
