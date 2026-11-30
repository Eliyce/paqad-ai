# Being bundled by another plugin: progress

The one place that says how far the work in [`REQUIREMENTS.md`](REQUIREMENTS.md) has got. Update it in the same pull request as the work it describes. The next slice to build is the first row of the Slices table, in delivery order, whose status is not **Done** and whose dependencies are all **Done**.

**Last updated:** 30 November 2026 (B0 answered; B1 to B6 being built on `feat/bundling-b0-b6`, [#932](https://github.com/Eliyce/paqad-ai/pull/932)).
**Priority:** a launch blocker for any product that bundles paqad (research D131). The research design is frozen (research D163), so build from these rulings without reopening them.

## Status words

- **Not started**: no code yet.
- **In progress**: a branch or pull request exists; link it.
- **Done**: merged to `main`, every "Done when" line met, evidence linked.
- **Blocked**: waiting on an unknown or an owner ruling; say which.

## Requirements

| # | Requirement | IDs | Owner | Status | Research ref | Pull request | Evidence |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Display name for every person-facing word | NAME-1 to NAME-5 | paqad | In progress (NAME-1 ratchet: 552 bare literals left in `src/`; NAME-2 to NAME-5 met) | D123, D131 item 1 | [#932](https://github.com/Eliyce/paqad-ai/pull/932) | 93c37ee8, 9554339f, bef09f85, 9c63f22b, fc92e0bf; `tests/unit/core/bundle-config*.test.ts`, `tests/unit/hooks/display-name-messages.test.ts`, `tests/unit/bundling/display-name-guard.test.ts` |
| 2 | Bundling plugin's id in the project's host settings | PID-1 to PID-4 | paqad | In progress | D131 item 2 | [#932](https://github.com/Eliyce/paqad-ai/pull/932) | 0a1f6d31; `tests/unit/install/plugin-settings-keys-bundle.test.ts` |
| 3 | Agent name prefix from a setting | AGT-1 to AGT-4 | paqad | In progress | D131 item 3 | [#932](https://github.com/Eliyce/paqad-ai/pull/932) | 02f6bf79; `tests/unit/adapters/paqad-hooks-prefix.test.ts`, `tests/integration/bundle-agent-prefix-git.test.ts` (AGT-4 met) |
| 4 | Framework path resolved on every machine; loud warning when missing | FW-1 to FW-5 | paqad | In progress | D131 item 4, D146 | [#932](https://github.com/Eliyce/paqad-ai/pull/932) | 6264a00c, d8c27941; `tests/unit/bundling/bundle-session.test.ts`, `tests/unit/adapters/framework-fallback-bundle.test.ts` |
| 5 | Codex hooks point into the bundle's own folder | CDX-1 to CDX-3 | paqad | In progress | D131 item 5 | [#932](https://github.com/Eliyce/paqad-ai/pull/932) | 3c442063; `tests/unit/adapters/codex-bundle-hooks.test.ts` |
| 6 | Self-update off inside a bundle | UPD-1 to UPD-3 | paqad | In progress | D132, D146 | [#932](https://github.com/Eliyce/paqad-ai/pull/932) | 21a9952f; `tests/unit/cli/update-bundled.test.ts`, `tests/unit/hooks/session-start-bundle-update.test.ts` |
| 7 | Version managed by the host product | VER-1 to VER-4 | paqad | In progress | D146 | [#932](https://github.com/Eliyce/paqad-ai/pull/932) | 9fe0fe2b; `tests/unit/cli/config-set-managed.test.ts`, `tests/unit/bundling/bundle-session.test.ts` |
| 8 | Generic hint when another product manages the project | HINT-1 to HINT-4 | paqad | In progress | D131, D144 | [#932](https://github.com/Eliyce/paqad-ai/pull/932) | 17479fb5; `tests/unit/hooks/bundle-hint.test.ts` |
| 9 | Release notes say when a release is major | REL-1 to REL-3 | paqad | In progress | D162 | [#932](https://github.com/Eliyce/paqad-ai/pull/932) | 6ba6e561; `tests/unit/ci/release-sync-release-type.test.ts` (REL-3 met) |

## Slices

| Slice | What it delivers | Requirements | Depends on | Status |
| --- | --- | --- | --- | --- |
| B0 | Answers to the unknowns; the bundle config settled | U-1 to U-3 | none | Done (answers below; the bundle config is `.paqad/configs/bundle.yaml` with `schema_version: 1`, `display_name`, `plugin_id`, `marketplace` with `key` and `source` (`source: github`, `repo`), `agent_prefix` defaulting to `paqad-`, and `managed_version`) |
| B1 | Display name | NAME-1 to NAME-5 | B0 | In progress, [#932](https://github.com/Eliyce/paqad-ai/pull/932) |
| B2 | Plugin id and agent prefix | PID-1 to PID-4, AGT-1 to AGT-4 | B0 | In progress, [#932](https://github.com/Eliyce/paqad-ai/pull/932) |
| B3 | Framework path and Codex hooks | FW-1 to FW-5, CDX-1 to CDX-3 | B0, U-1, U-2 | In progress, [#932](https://github.com/Eliyce/paqad-ai/pull/932) |
| B4 | Self-update off and managed version | UPD-1 to UPD-3, VER-1 to VER-4 | B0 | In progress, [#932](https://github.com/Eliyce/paqad-ai/pull/932) |
| B5 | Hint and committed marker | HINT-1 to HINT-4 | B2 | In progress, [#932](https://github.com/Eliyce/paqad-ai/pull/932) |
| B6 | Major releases marked in the notes | REL-1 to REL-3 | none | In progress, [#932](https://github.com/Eliyce/paqad-ai/pull/932) |

## Unknowns

| ID | Question | Status | Answer and source |
| --- | --- | --- | --- |
| U-1 | How hooks and the agent entry file learn where the bundling plugin is installed on each host | Answered | Claude Code gives hooks `${CLAUDE_PLUGIN_ROOT}` (substituted in `hooks.json` and exported to the hook) and `${CLAUDE_PLUGIN_DATA}`. The install root is versioned (`~/.claude/plugins/cache/<marketplace>/<plugin>/<version>/`) and changes with every version; the stable per-plugin folder is `~/.claude/plugins/data/<plugin>-<marketplace>/`, which is `CLAUDE_PLUGIN_DATA`. The variables are not visible to Bash tool commands, so the agent cannot read them. Design: the committed `.paqad/framework-path.txt` holds `~/.paqad-ai/bundles/<plugin-id-slug>/current`, the same text on every machine, and the bundling plugin's session start repoints that link at its stable data copy. Sources: [plugins reference, environment variables](https://code.claude.com/docs/en/plugins-reference), [finding plugins on disk](https://code.claude.com/docs/en/plugins/loading.md); `runtime/hooks/plugin-session-start.mjs` already copies the plugin into `CLAUDE_PLUGIN_DATA` and repoints a link at it. |
| U-2 | Whether Codex gives plugin hooks a stable, versioned root folder | Answered | Codex gives plugin hooks `PLUGIN_ROOT` and `PLUGIN_DATA`, and also `CLAUDE_PLUGIN_ROOT` and `CLAUDE_PLUGIN_DATA` for compatibility. Commands run through `$SHELL`. The install root is versioned (`~/.codex/plugins/cache/<marketplace>/<plugin>/<version>/`); the stable data folder is `$CODEX_HOME/plugins/data/<plugin>-<marketplace>`. So, as on Claude Code, there is no stable install root, only a stable data folder. Codex hooks in bundled mode run through the bundle link, which follows each update at session start. Still unproven: when Codex removes old version folders. Sources: [Codex plugins, build](https://developers.openai.com/codex/plugins/build), [hooks](https://learn.chatgpt.com/docs/hooks), `openai/codex` `codex-rs/hooks/src/engine/discovery.rs`. |
| U-3 | Which person-facing strings live outside `src/` | Answered | Counted on this branch: about 55 lines in about 19 files under `runtime/hooks/` (stop reasons, `systemMessage`, `additionalContext`), 2 in `runtime/hooks/*.sh`, about 40 HUD labels in `runtime/claude-plugin/mod/`, 13 generated plugin agents (from `src/stage-isolation/agent-writer.ts`), about 17 hand-written and about 160 generated discovery skills, about 17 narration templates and 21 front matter lines in `runtime/base/`, 10 narration templates in the generated router and bootstrap files, 11 entry file templates in `runtime/templates/agent-configs/`, 5 lines in `runtime/scripts/`, and the plugin manifest's display name. In `src/` there are about 430 string literals with a bare "paqad" in about 200 files. Two strings were duplicated: the task list text (`agent-entry-prompt-gate.mjs` and `mod/desktop-view.ts`) and the cloud band line (`hud-heartbeat.mjs` and `mod/commands.ts`). Source: a search of this repository. |

## Owner rulings

| Question | Status | Ruling |
| --- | --- | --- |
| Does paqad used alone also get the loud warning instead of the silent fallback | Answered 30 November 2026 | Yes. Every project's entry file now says "Checks are off: <display name> missing" with the fix. When paqad is disabled the agent still acts as a normal assistant. |
| Casing of the default name ("Paqad" or today's "paqad") | Answered 30 November 2026 | Lowercase "paqad". NAME-2 and HINT-3 in REQUIREMENTS.md now say so. |
| Name and place of the bundle config and the committed marker | Answered 30 November 2026 | One committed file, `.paqad/configs/bundle.yaml`, is both. The hook namespace is the part of `plugin_id` before the `@`. |
| How NAME-1 lands | Answered 30 November 2026 | As a ratchet. The surfaces NAME-1 names are fully converted and a guard allows no bare "paqad" there; every other string in `src/` is held by a baseline count that can only go down; any new bare literal fails the build. NAME-1 stays In progress until the count reaches zero. |
| Release type for this work | Answered 30 November 2026 | Minor. |

## Context, not to build

- The read surface (S1) and heartbeat (S2) in [`../local-status-and-resume/PROGRESS.md`](../local-status-and-resume/PROGRESS.md) are no longer launch blockers for host products (research D99, shrunk by D123).
- `hud.band` through `config set` is no longer needed (research D88, superseded by D123).
- paqad's own Codex plugin, `Eliyce/paqad-codex-plugin`, is still planned for people who use paqad alone (research D96).
- `.paqad/` paths stay as they are (research D130).

## Log

- 26 November 2026: requirements v1.0 and this tracker added.
- 30 November 2026: B0 answered (U-1 to U-3, with sources); the owner rulings recorded; REQUIREMENTS.md v1.1 (lowercase default name, `.paqad/configs/bundle.yaml` settled, the warning for every project); B1 to B6 started in [#932](https://github.com/Eliyce/paqad-ai/pull/932).
- 30 November 2026: B1 to B6 built in fourteen commits (93c37ee8 to 6ba6e561), each with its tests; NAME-1 stays In progress as a ratchet with 552 bare literals left in `src/`; a minor changeset added.
