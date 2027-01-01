---
id: "TD-01M6S054YFFWH3E2A305XF0TDN"
title: "An agent-opened question over 5 options skips the earlier check"
kind: "gap"
severity: "low"
status: "open"
files:
  - "src/decisions/authoring.ts"
found_in:
  change: "01M6RF9KPAM4XSEYPVGBBWZP70"
  issue: null
  stage: "review"
found_by: "paqad-review"
session: "8227e3c6-8b8e-4b12-af7a-b6ea0a107fe9"
created_at: "2026-11-06T17:57:55.753Z"
reopened_at: null
issue: null
closed_reason: null
---

## What

An agent-opened question with more than 5 options gets no earlier check. `paqad-ai decision create` and `create.mjs` with 6 options both open a pending packet with no `earlier_check`, because a packet over 5 options has no fingerprint. In most categories the question must still be rated before it is answered, so it no longer closes at once. A category that is never rated still can.

The spec allows this in FR-11. When this was found, none of the 160 resolved packets in this repository had this shape. It needs an unusual packet, and an agent can already pass the check with `suggest --none --reason`, so the check forces a step and not a judgement.

Fixed since: a category outside the list. `create.mjs` now opens a question through the same function as the CLI, `openQuestion` in `src/decisions/question-verbs.ts`, and both refuse an unknown category.

Still to do: decide whether a question over 5 options should list titles too.
