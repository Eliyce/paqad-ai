---
id: "TD-01M8GSZFTXQ8BWC9799KBGDWX5"
title: "paqad-ai update can write npm Codex hook entries back after the OpenAI plugin removed them"
kind: "bug"
severity: "medium"
status: "closed"
files:
  - "runtime/hooks/plugin-session-start.mjs"
  - "src/update/updater.ts"
found_in:
  change: "01M8GN3RJK86VESDBZ8WPJQFBX"
  issue: "924"
  stage: "review"
found_by: "paqad-review"
session: "a8be72ef-5b2c-4cd8-b2a2-0ce5c37b60af"
created_at: "2026-11-28T10:07:27.031Z"
reopened_at: null
issue: null
closed_reason: "Fixed in 2c983395: the Codex plugin starts its background update with --codex-plugin, and the updater then leaves .codex/hooks.json alone."
---

## What

On a Codex project with the OpenAI plugin active, the plugin SessionStart (runtime/hooks/plugin-session-start.mjs, removeNpmCodexHookEntries) strips paqad's npm-route entries from the project `.codex/hooks.json`. But the same SessionStart can spawn `paqad-ai update --silent` (maybeRefreshVersion), and FrameworkUpdater (src/update/updater.ts:231-242) only skips the Claude hook artifacts when a plugin owns the hooks; it has no Codex equivalent, so the codex adapter candidate `.codex/hooks.json` can be written back with npm entries, and the next session strips them again. Result: a committed `.codex/hooks.json` flaps between runs, and each change may make Codex ask to trust the project hooks again.

Fix: in the updater, skip the Codex hook artifact when the OpenAI plugin is active for the project (e.g. a plugin-active marker written by a codex-cli SessionStart, or a seen-record for the OpenAI plugin), mirroring pluginOwnsClaudeHooks. Add a test that `update` after a Codex plugin session leaves `.codex/hooks.json` without paqad entries.
