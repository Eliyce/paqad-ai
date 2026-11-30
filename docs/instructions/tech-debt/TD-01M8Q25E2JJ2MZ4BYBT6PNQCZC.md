---
id: "TD-01M8Q25E2JJ2MZ4BYBT6PNQCZC"
title: "managed_version write: scope the minimum_version edit to the updates block"
kind: "bug"
severity: "low"
status: "open"
files:
  - "runtime/hooks/lib/bundle-session.mjs"
found_in:
  change: "01M8PKV33BBARJJN9CTERDS8A3"
  issue: null
  stage: "review"
found_by: "paqad-review"
session: "b19d7595-bf24-4be0-93ae-7b2105e6afef"
created_at: "2026-11-30T20:25:57.035Z"
reopened_at: null
issue: null
closed_reason: null
---

## What

writeMinimumVersion (runtime/hooks/lib/bundle-session.mjs:125-126) is a regex re-implementation rather than setTeamConfigValue (FR-15): it rewrites the first indented `minimum_version:` line anywhere in paqad.yaml, not necessarily under `updates:`. Any other indented minimum_version key ahead of updates would be overwritten and the reset would repeat every session. Scope the edit to the updates block, or call the CLI's setTeamConfigValue path.
