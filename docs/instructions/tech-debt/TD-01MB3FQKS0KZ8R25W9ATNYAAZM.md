---
id: "TD-01MB3FQKS0KZ8R25W9ATNYAAZM"
title: "On Codex the entry gate tells the agent to read CLAUDE.md, but the entry file is AGENTS.md"
kind: "bug"
severity: "medium"
status: "open"
files:
  - "runtime/hooks/agent-entry-gate.mjs"
  - "runtime/hooks/agent-entry-prompt-gate.mjs"
  - "runtime/hooks/lib/agent-entry-sentinel.mjs"
found_in:
  change: "01MB3CMQSR8FEEYSEYHJE4N089"
  issue: "944"
  stage: "documentation_sync"
found_by: "paqad-documentation-sync"
session: "065b7456-4496-427d-a12f-e9d5a6405b41"
created_at: "2026-12-30T12:45:21.014Z"
reopened_at: null
issue: null
closed_reason: null
---

## What

On Codex the entry gate and the prompt gate tell the agent to read `CLAUDE.md`. The Codex entry file is `AGENTS.md`.

`entryFile` returns `PAQAD_ENTRY_FILE` or, when that is not set, `CLAUDE.md`. No adapter, hook command or script in the repo sets `PAQAD_ENTRY_FILE`, so every host gets the default. The same function names the entry file when paqad checks whether the loaded entry file changed, so on a project with no `CLAUDE.md` a change to `AGENTS.md` is not seen either.

Possible fix: pick the entry file from the host the hook runs under, and test the block text on Codex.
