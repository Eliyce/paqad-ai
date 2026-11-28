---
id: "TD-01M8GQQFEMNJNBEWYY3KT4ZFR6"
title: "Plugin repair advice names claude plugin commands inside Codex"
kind: "gap"
severity: "medium"
status: "open"
files:
  - "runtime/hooks/capability-gate.mjs"
found_in:
  change: "01M8GN3RJK86VESDBZ8WPJQFBX"
  issue: "924"
  stage: "development"
found_by: "orchestrator"
session: "a8be72ef-5b2c-4cd8-b2a2-0ce5c37b60af"
created_at: "2026-11-28T09:28:07.341Z"
reopened_at: null
issue: null
closed_reason: null
---

## What

## What happens

When paqad runs from a plugin, its repair advice names `claude plugin` commands (for example in `runtime/hooks/capability-gate.mjs`, `runtime/hooks/lib/hud-heartbeat.mjs`, `src/install/plugin-migration.ts`, `src/core/errors/schema-version-error.ts`, `src/stage-isolation/recipes.ts`). Inside Codex, with the OpenAI plugin, those commands do not exist.

## Expected

On the `codex-cli` host the advice names the Codex steps: `codex plugin marketplace upgrade`, or reinstalling paqad from the Plugins list, and `/hooks` to trust the hooks again.

## Where

Each place that prints `claude plugin` advice picks the wording by host. Add a test per message for the codex-cli wording.
