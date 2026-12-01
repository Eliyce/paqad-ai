---
id: "TD-01M8Q24ZS99QCA2P8DV75EE5WJ"
title: "NAME-4 guard: fold into quality-ratchet, close the (NAME-3) comment escape, cover all FR-5 surfaces"
kind: "debt"
severity: "medium"
status: "open"
files:
  - "tests/unit/bundling/display-name-guard.ts"
found_in:
  change: "01M8PKV33BBARJJN9CTERDS8A3"
  issue: null
  stage: "review"
found_by: "paqad-review"
session: "b19d7595-bf24-4be0-93ae-7b2105e6afef"
created_at: "2026-11-30T20:25:42.370Z"
reopened_at: null
issue: null
closed_reason: null
---

## What

NAME-4 guard (tests/unit/bundling/display-name-guard.ts) is a vitest test with its own JSON baseline instead of the src/quality-ratchet module FR-7 names. It runs inside pnpm run ci (test:coverage) and meets AC-9, so accepted. Follow-ups: (1) the `(NAME-3)` comment within 3 lines above a literal exempts it, an open escape hatch outside the spec's explicit allowlist (line 80); (2) NAMED_SURFACES omits FR-5 surfaces: runtime/hooks/plugin-session-start.mjs, stage-agent-start/completion.mjs, src/cli/commands/stage.ts, src/stage-isolation/agent-writer.ts, skill-index-gen.mjs and the runtime/templates/agent-configs/*.hbs entry templates; (3) fold into quality-ratchet so one ratchet owns baselines.
