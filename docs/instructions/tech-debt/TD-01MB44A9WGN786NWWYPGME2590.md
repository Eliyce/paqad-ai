---
id: "TD-01MB44A9WGN786NWWYPGME2590"
title: "Adjudicator re-ranks without the undo tie-break and writes the packet without the lock"
kind: "bug"
severity: "medium"
status: "closed"
files:
  - "src/decisions/scoring/adjudicate.ts"
found_in:
  change: "01MB3WCD56490YHSAR0S2AFSR8"
  issue: null
  stage: "review"
found_by: "paqad-review"
session: "657c96b4-97b8-4ec3-bf69-83747b87d1d3"
created_at: "2026-12-30T18:45:04.997Z"
reopened_at: null
issue: null
closed_reason: "Fixed in this change: unproven first rater, per-option undo order, lock on the re-check, and no person recorded for a stage agent"
---

## What

adjudicate re-ranks with rankOptions but passes no undo_class per option (the packet stores only the best option's class), so the undo tie-break uses the unknown default for every option. On tied stars the recommendation can flip even when the Adjudicator strikes nothing. Also adjudicate reads and writes the packet without withPacketLock, unlike improve and score. Fix: persist undo class per option, keep the existing order when no flip changes a score, and wrap adjudicate in the lock. File: src/decisions/scoring/adjudicate.ts.
