---
id: "TD-01M8Q25F13ZWX258H6C5MXPWN9"
title: "display_name: refuse $ and control characters; use a replacer function in brandAgentText"
kind: "bug"
severity: "medium"
status: "open"
files:
  - "src/stage-isolation/agent-writer.ts"
found_in:
  change: "01M8PKV33BBARJJN9CTERDS8A3"
  issue: null
  stage: "review"
found_by: "paqad-review"
session: "b19d7595-bf24-4be0-93ae-7b2105e6afef"
created_at: "2026-11-30T20:25:58.009Z"
reopened_at: null
issue: null
closed_reason: null
---

## What

display_name validation (src/bundle/config.ts:44 and runtime/hooks/lib/bundle-config.mjs:25) refuses CR, LF, backtick and *_[]<>#|\ but allows `$`, tab, other C0 controls and U+2028/U+2029. brandAgentText (src/stage-isolation/agent-writer.ts:155) passes the name as a String.replace replacement string, so `$&`, `$'` or `` $` `` in a display name expand to matched or trailing agent text in every generated agent file. Refuse `$` and all control/line-separator characters in both readers, and use a replacer function.
