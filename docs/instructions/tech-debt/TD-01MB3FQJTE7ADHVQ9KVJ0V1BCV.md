---
id: "TD-01MB3FQJTE7ADHVQ9KVJ0V1BCV"
title: "An old usage-limit notice can outlive its change or stage"
kind: "bug"
severity: "low"
status: "open"
files:
  - "src/cli/commands/status.ts"
  - "src/stage-evidence/usage-stop.ts"
found_in:
  change: "01MB3CMQSR8FEEYSEYHJE4N089"
  issue: "944"
  stage: "documentation_sync"
found_by: "paqad-documentation-sync"
session: "065b7456-4496-427d-a12f-e9d5a6405b41"
created_at: "2026-12-30T12:45:20.037Z"
reopened_at: null
issue: null
closed_reason: null
---

## What

At session start and in `paqad-ai status`, paqad can still say `Paused by usage limit` for a stop whose change is closed or missing, or whose stage has ended or started again.

`usageStopMayShow` hides such a stop only when its cause is an interrupt. A usage-limit stop always passes that check, and an ordinary prompt never clears one, so the notice stays until a continue clears it or a newer stop replaces it. The band is less affected: it already hides a stop of another change or of a stage that ended.

Possible fix: use the same check for both causes, and decide first whether a usage limit should also hide when its stage started again.
