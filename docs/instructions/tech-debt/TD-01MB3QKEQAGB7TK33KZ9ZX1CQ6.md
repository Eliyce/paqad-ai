---
id: "TD-01MB3QKEQAGB7TK33KZ9ZX1CQ6"
title: "checks run says tests fail alone when it never reran them"
kind: "bug"
severity: "medium"
status: "open"
files:
  - "src/checks/isolation-rerun.ts"
  - "src/cli/commands/checks.ts"
found_in:
  change: "01MB3CMQSR8FEEYSEYHJE4N089"
  issue: "944"
  stage: "development"
found_by: "paqad-development"
session: "065b7456-4496-427d-a12f-e9d5a6405b41"
created_at: "2026-12-30T15:02:53.378Z"
reopened_at: null
issue: null
closed_reason: null
---

## What

When a test fails in the parallel run, `paqad-ai checks run` reruns it alone to tell a real failure from one caused by load. If it cannot build a selector for the test, it does not rerun it: `checks.json` records 0 attempts with the reason `no-selector` and the verdict `real`. The printed line still says `N tests fail alone`, so a test that was never run alone is reported as a proven failure.

Seen with two e2e tests that only hit their time limit in the full run. Both had no file path in the parsed result, both were recorded with 0 attempts, and both passed when run alone.

A fix needs two parts:

- Say plainly how many tests were rerun alone and how many could not be, with the reason. A test that was not rerun must still block the run, but not be called a failure alone.
- Find out why the parsed result of these tests has no file path or selector, and fill it in so they can be rerun.
