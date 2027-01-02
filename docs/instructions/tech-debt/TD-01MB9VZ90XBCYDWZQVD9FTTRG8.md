---
id: "TD-01MB9VZ90XBCYDWZQVD9FTTRG8"
title: "A build lock left behind makes every later end-to-end run hang"
kind: "bug"
severity: "medium"
status: "open"
files:
  - "tests/e2e/helpers/ensure-built.ts"
found_in:
  change: null
  issue: null
  stage: null
found_by: "orchestrator"
session: "b6947f17-ac3f-45c0-ae86-31c18d7776a9"
created_at: "2027-01-02T00:14:41.617Z"
reopened_at: null
issue: null
closed_reason: null
---

## What

The end-to-end tests share one build through a lock folder, `.tmp/built-cli.lock`. When `dist/` is out of date and the first test to take the lock has a 30 second hook limit, the hook can time out while the build still runs and the lock folder stays behind. Every later test that needs the build then waits until its own limit, up to 10 minutes, and so does every later run, until a person removes the folder.

## Why it matters

One slow build turns into seven failed test files that say only "Hook timed out", and a rerun fails the same way.

## Fix

Write the owner's process id into the lock and take the lock over when that process is gone, or build once in a global setup step. Give `cli-interactions` and `package-readiness` the same hook limit as the other tests that build.
