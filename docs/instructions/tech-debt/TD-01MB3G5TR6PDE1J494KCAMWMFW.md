---
id: "TD-01MB3G5TR6PDE1J494KCAMWMFW"
title: "The prompt hook can log a few words of broken input"
kind: "bug"
severity: "low"
status: "open"
files:
  - "runtime/hooks/agent-entry-prompt-gate.mjs"
  - "runtime/hooks/lib/hook-log.mjs"
found_in:
  change: "01MB3CMQSR8FEEYSEYHJE4N089"
  issue: "944"
  stage: "development"
found_by: "paqad-development"
session: "065b7456-4496-427d-a12f-e9d5a6405b41"
created_at: "2026-12-30T12:53:06.908Z"
reopened_at: null
issue: null
closed_reason: null
---

## What

## What

When the prompt hook gets input that is not valid JSON, it writes the parser's own error to `.paqad/logs/hook-failures.log`. Node's message can quote the first few characters of the input, so a few words of what a person typed can reach a local log file.

`emitRoute`, `isHumanPrompt` and `continueContext` in `runtime/hooks/agent-entry-prompt-gate.mjs` pass the caught error to `logHookFailure`, and `describe` in `runtime/hooks/lib/hook-log.mjs` writes `error.message` unchanged. Seen by sending broken input to the hook in a throwaway project: when the input does not start as JSON, the log line quoted its first characters. When it breaks later, the message named only a position.

The host normally sends valid JSON and the log stays on the machine, so the chance and the effect are small.

Possible fix: when the error is a `SyntaxError` from reading the hook input, log a fixed sentence such as "the hook input is not valid JSON" instead of the message. Other hooks that log a parse error of their input the same way should get the same rule.
