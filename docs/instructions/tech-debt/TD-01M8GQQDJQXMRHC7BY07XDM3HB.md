---
id: "TD-01M8GQQDJQXMRHC7BY07XDM3HB"
title: "Stage write guard reads a sed expression as the file being written"
kind: "bug"
severity: "medium"
status: "open"
files:
  - "src/stage-isolation/bash-write-guard.ts"
found_in:
  change: "01M8GN3RJK86VESDBZ8WPJQFBX"
  issue: "924"
  stage: "development"
found_by: "orchestrator"
session: "a8be72ef-5b2c-4cd8-b2a2-0ce5c37b60af"
created_at: "2026-11-28T09:28:05.423Z"
reopened_at: null
issue: null
closed_reason: null
---

## What

## What happens

A High Table seat ran an in-place `sed -i` edit on its own notes file under `.paqad/tmp/high-table/`. The stage write guard refused it as a write outside `.paqad/tmp/high-table/`. It read part of the sed expression as the write target. Two seats hit this while building the OpenAI plugin (integration-architect and product-owner) and worked around it with a heredoc or `perl` plus `mv`.

## Expected

`sed -i '<expr>' <file>` is judged by its file operands only. The expression argument is never treated as a path.

## Where

`src/stage-isolation/bash-write-guard.ts` (the shell write parser behind `runtime/hooks/stage-agent-write-guard.mjs`). Add a test: `sed -i 's/macOS/Mac/' .paqad/tmp/high-table/x.json` from a paqad-expert is allowed, and `sed -i 's/a/b/' src/x.ts` is refused.
