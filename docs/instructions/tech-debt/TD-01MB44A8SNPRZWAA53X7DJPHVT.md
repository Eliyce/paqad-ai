---
id: "TD-01MB44A8SNPRZWAA53X7DJPHVT"
title: "Independence and human identity rest on SE_AGENT_ID being exported; a missing id at first rating is not recorded as unproven"
kind: "gap"
severity: "medium"
status: "closed"
files:
  - "src/decisions/decided-by.ts"
  - "src/decisions/scoring/adjudicate.ts"
  - "src/decisions/scoring/score-check.ts"
found_in:
  change: "01MB3WCD56490YHSAR0S2AFSR8"
  issue: null
  stage: "review"
found_by: "paqad-review"
session: "657c96b4-97b8-4ec3-bf69-83747b87d1d3"
created_at: "2026-12-30T18:45:03.857Z"
reopened_at: null
issue: null
closed_reason: "Fixed in this change: unproven first rater, per-option undo order, lock on the re-check, and no person recorded for a stage agent"
---

## What

The Adjudicator independence check compares its agent id with ids the packet recorded earlier. When the first rater had no SE_AGENT_ID (host without the start hook, or an agent that skipped the export), score_check.rated_by is empty, the check finds nothing to compare, and independence is only marked false when the Adjudicator itself has no id. Auto can then take a pick the Adjudicator may have rated itself. Fix: record independent=false at first rating when the rater id is missing, and make auto refuse it. File: src/decisions/scoring/score-check.ts (rated_by), src/decisions/scoring/adjudicate.ts (assertNotTheRater).
Related: resolverIdentity in src/decisions/decided-by.ts returns human whenever SE_AGENT_ID is unset, so an agent that skips the export records a human answer. Only a start hook instruction protects it today.
