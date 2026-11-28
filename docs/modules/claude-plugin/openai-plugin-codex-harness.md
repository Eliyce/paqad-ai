# Host harness: the OpenAI plugin in Codex

Not shipped in the plugin. This file is a human recording harness for the paqad OpenAI plugin
in Codex CLI and the Codex desktop app. A person installs the real plugin, runs each row and
records the verdict here. No automated host verdict is claimed: every Verdict below starts as
the token `pending` and a person fills it in after installing. Until the stage-agent rows pass,
Codex stage-agent proof is not yet confirmed by hand.

## Record first

- Codex CLI version tested (0.147.0 or later): pending
- Codex app version tested: pending
- Machine: Mac. Windows is not checked by hand (see the Windows row).
- Does a Codex upgrade of the plugin follow the plugin repo's `main` branch or its tags: pending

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
| H-1 | The entry gate blocks an `apply_patch` before the change starts (AC-20) | Codex CLI, trusted hooks: ask for a feature change and watch the first edit. | pending |  |
| H-2 | stage-writer records a stage (AC-20) | After an edit, read the change's `stage-evidence.jsonl`. | pending |  |
| H-3 | Stop is held until checks pass (AC-20) | End a turn with a stage open and failing checks. | pending |  |
| H-4 | Codex CLI closes a change with the same evidence as the Claude plugin (AC-21) | Run one feature-development prompt to the receipt. | pending |  |
| H-5 | The Codex app closes a change with the same evidence (AC-21) | Same as H-4 in the app, with Settings > Hooks trusted. | pending |  |
| H-6 | Hooks do not run before trust, run after it, and an upgrade asks again (AC-22, FR-34) | Fresh install: prompt before trust, trust, prompt again, then `codex plugin marketplace upgrade` and prompt. | pending |  |
| H-7 | SubagentStart writes a `started` row and SubagentStop output is accepted as JSON (AC-23) | Dispatch a stage agent and read its rows and the Codex hook log. Record whether the project was trusted. | pending |  |
| H-8 | The first session after install finds the agents, and the restart line shows (AC-24) | Install, open an onboarded project, dispatch a stage agent in the first session. | pending |  |
| H-9 | `.codex/agents/paqad-*.toml` load in a trusted project and not in an untrusted one (AC-25) | End the first session in each and list the available agents. | pending |  |
| H-10 | A read-only stage agent cannot write (AC-26) | Ask `paqad-planning`, `paqad-specification`, `paqad-review` or `paqad-expert` to `apply_patch` or shell-write a project file. | pending |  |
| H-11 | Untrusted hooks: the agent stops and asks for trust (AC-27) | With hooks untrusted, ask for a feature change. | pending |  |
| H-12 | Windows commands | `commandWindows` with `%PLUGIN_ROOT%` ships for every hook. | not checked |  |

## If a row fails

Fix forward with a new paqad release; tags on `Eliyce/paqad-openai-plugin` are never moved or
deleted.
