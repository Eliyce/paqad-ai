# Host harness: the OpenAI plugin in Codex

Not shipped in the plugin. This file is a human recording harness for the paqad OpenAI plugin
in Codex CLI and the Codex desktop app. A person installs the real plugin, runs each row and
records the verdict here. No automated host verdict is claimed: every Verdict below starts as
the token `pending` and is filled in only after someone ran the row. Codex stage-agent proof is
not yet confirmed by hand: the stage-agent rows H-9 and H-10 are still open.

## Record first

- Codex CLI version tested (0.147.0 or later): 0.180.0-alpha.5.1, on 2026-12-30. Stable 0.178 was not run.
- Codex app version tested: pending
- Machine: Mac. Windows is not checked by hand (see the Windows row).
- Does a Codex upgrade of the plugin follow the plugin repo's `main` branch or its tags: the
  `main` branch, on the version above. Codex also refreshes the marketplace by itself at startup.

## Manual install

1. The release job `publish-openai-plugin` assembles the tree with `--host openai` and pushes it
   to `Eliyce/paqad-openai-plugin` on every paqad-ai release. There is no manual push.
2. Codex CLI: run `codex plugin marketplace add Eliyce/paqad-openai-plugin`, install **paqad**
   from the Plugins list, then open `/hooks` and trust paqad's hooks.
3. Codex app: add the same marketplace, install **paqad**, turn it on for the project with
   `[plugins."paqad@eliyce"] enabled = true` in `.codex/config.toml`, then trust paqad's hooks in
   Settings > Hooks.
4. Trust the project, so Codex reads `.codex/agents`.
5. Open a project already onboarded for paqad (any route) and start a session.

## Rows

| Row | What to check | How to check | Verdict | Evidence |
|---|---|---|---|---|
| H-1 | The entry gate blocks an `apply_patch` before the change starts (AC-20) | Codex CLI, trusted hooks: ask for a feature change and watch the first edit. | pass | The entry gate blocked the first `apply_patch`. Codex CLI 0.180.0-alpha.5.1, 2026-12-30, project trusted. A scripted mock model drove the run, so it proves the tools and hooks, not that a model follows the router. |
| H-2 | stage-writer records a stage (AC-20) | After an edit, read the change's `stage-evidence.jsonl`. | pending |  |
| H-3 | Stop is held until checks pass (AC-20) | End a turn with a stage open and failing checks. | pending |  |
| H-4 | Codex CLI closes a change with the same evidence as the Claude plugin (AC-21) | Run one feature-development prompt to the receipt. | pending |  |
| H-5 | The Codex app closes a change with the same evidence (AC-21) | Same as H-4 in the app, with Settings > Hooks trusted. | pending |  |
| H-6 | Hooks do not run before trust, run after it, and an upgrade asks again (AC-22, FR-34) | Fresh install: prompt before trust, trust, prompt again, then `codex plugin marketplace upgrade` and prompt. | partly | Codex CLI 0.180.0-alpha.5.1, 2026-12-30. An upgrade asks again: pass, see [Trust after an upgrade](#trust-after-an-upgrade). Hooks ran once trusted. No result is recorded for a prompt before trust. |
| H-7 | SubagentStart writes a `started` row and SubagentStop output is accepted as JSON (AC-23) | Dispatch a stage agent and read its rows and the Codex hook log. Record whether the project was trusted. | pass | A `started` row was written, then `completed` rows with the report status read from the agent's text. Codex CLI 0.180.0-alpha.5.1, 2026-12-30, project trusted. A scripted mock model drove the run, so it proves the tools and hooks, not that a model follows the router. |
| H-8 | The first session after install finds the agents, and the restart line shows (AC-24) | Install, open an onboarded project, dispatch a stage agent in the first session. | partly | The restart line shows in the first session: pass. That session does not offer the paqad agents yet; the second session lists all of them. Codex CLI 0.180.0-alpha.5.1, 2026-12-30, project trusted. A scripted mock model drove the run, so it proves the tools and hooks, not that a model follows the router. |
| H-9 | `.codex/agents/paqad-*.toml` load in a trusted project and not in an untrusted one (AC-25) | End the first session in each and list the available agents. | pending |  |
| H-10 | A read-only stage agent cannot write (AC-26) | Ask `paqad-planning`, `paqad-specification`, `paqad-review` or `paqad-expert` to `apply_patch` or shell-write a project file. | pending |  |
| H-11 | Untrusted hooks: the agent stops and asks for trust (AC-27) | With hooks untrusted, ask for a feature change. | pending |  |
| H-12 | Windows commands | `commandWindows` with `%PLUGIN_ROOT%` ships for every hook. | not checked |  |
| H-13 | A finished helper can be resumed and keeps its agent id | Dispatch a stage agent, let it return, resume it with the tool the session lists, then read its rows. | pass | `send_input` (first tool set) and `followup_task` (second tool set) both resumed the helper under the same agent id. SubagentStart wrote no second `started` row; SubagentStop ran again and wrote a second `completed` row. Codex CLI 0.180.0-alpha.5.1, 2026-12-30, project trusted. A scripted mock model drove the run, so it proves the tools and hooks, not that a model follows the router. |

The Codex app and Windows were not run for any row.

Row H-10 covers shell writes and `apply_patch`. For `paqad-choice-finder` the edit limit is only an
instruction on Codex: no tool list stops an `apply_patch`, and the write guard looks at shell commands only.

### Trust after an upgrade

Each release was installed fresh, trusted (14 of 14 hooks read `trusted`), then moved forward one
release with `codex plugin marketplace upgrade`.

| From | To | Hook files changed | Hooks to trust again |
|---|---|---|---|
| 1.134.0 | 1.135.0 | 22 | 14 of 14 |
| 1.135.0 | 1.136.0 | 0 | 14 of 14 |
| 1.136.0 | 1.136.1 | 0 | 14 of 14 |
| 1.136.1 | 1.136.2 | 0 | 14 of 14 |

In these four runs trust was written to a throwaway test config, in the format Codex itself
writes. A separate control on 1.136.2 was trusted through Codex's own "Trust all" screen: changing
only the plugin's README made all 14 hooks ask again, and putting it back made all 14 trusted.

## Helper tools by Codex version

Codex has two sets of helper tools, and the model decides which one a session lists. On the tested
version most listed models have the second set. paqad's router picks the tool by what the session
lists, never by a version or model name.

| Action | First tool set | Second tool set |
|---|---|---|
| Start a helper | `spawn_agent` | `spawn_agent` (with `fork_turns`: `none` or `all`, default `all`) |
| Wait | `wait_agent`, for the agents you name | `wait_agent`, returns after any one update or its timeout, with no result |
| Resume | `send_input`, after `resume_agent` if the helper was closed | `followup_task` |
| Message without a new turn | none recorded | `send_message` |
| Stop | `close_agent` | `interrupt_agent` |
| List | none recorded | `list_agents` |

The second set has no `send_input`: calling it returns "unsupported call". The default `all` copies
the whole conversation into the helper, so the router passes `none`.

## If a row fails

Fix forward with a new paqad release; tags on `Eliyce/paqad-openai-plugin` are never moved or
deleted.
