---
id: "TD-01M8NXT30E7ZZDED457GK3V282"
title: "Spec-review defect rows are dropped at freeze, so review cannot check them"
kind: "gap"
severity: "medium"
status: "open"
files:
  - "src/spec/spec-freeze.ts"
found_in:
  change: "01M8NKSK002DYKK3BMQB1FB286"
  issue: null
  stage: "review"
found_by: "paqad-review"
session: "70222830-a69d-4159-9df0-1d85341ded83"
created_at: "2026-11-30T09:50:36.523Z"
reopened_at: null
issue: null
closed_reason: null
---

## What

The frozen specification.json keeps only the spec-review summary (defect_count 80, all major) from summarizeSpecReview in src/spec/spec-freeze.ts. The defect rows themselves are not kept in the bundle or the session, so no later stage can read, confirm or contest them. The review stage for this change could not check the 80 major spec-review findings. Keep the open defect rows (id, severity, text, criterion) next to the summary, or write them to a bundle file the review digest reads.
