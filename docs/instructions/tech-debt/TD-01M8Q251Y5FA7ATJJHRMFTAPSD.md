---
id: "TD-01M8Q251Y5FA7ATJJHRMFTAPSD"
title: "Docs: codex-cli technical.md bundle link and stored journeys for the checks-off warning (FR-18)"
kind: "gap"
severity: "low"
status: "open"
files:
  - "src/adapters/codex/codex-adapter.ts"
found_in:
  change: "01M8PKV33BBARJJN9CTERDS8A3"
  issue: null
  stage: "review"
found_by: "paqad-review"
session: "b19d7595-bf24-4be0-93ae-7b2105e6afef"
created_at: "2026-11-30T20:25:44.604Z"
reopened_at: null
issue: null
closed_reason: null
---

## What

Docs drift left to documentation sync: docs/adapters or codex-cli technical.md should name the bundle link $HOME/.paqad-ai/bundles/<slug>/current for Codex hooks, and stored journeys that describe the silent framework fallback should describe the "Checks are off: <display name> missing" warning (FR-18).
