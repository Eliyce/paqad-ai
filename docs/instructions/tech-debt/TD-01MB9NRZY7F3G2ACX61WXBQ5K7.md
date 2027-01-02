---
id: "TD-01MB9NRZY7F3G2ACX61WXBQ5K7"
title: "A release under an exception shows an older version's score as its own"
kind: "bug"
severity: "low"
status: "open"
files:
  - "src/authoring/stages/agent-release.ts"
  - "src/authoring/stages/release.ts"
found_in:
  change: "01MB8AM73JP9BFXGCTS4BVXRKC"
  issue: "965"
  stage: null
found_by: "orchestrator"
session: "b6947f17-ac3f-45c0-ae86-31c18d7776a9"
created_at: "2027-01-01T22:26:24.279Z"
reopened_at: null
issue: null
closed_reason: null
---

## What

When the evals step is skipped by an owner exception, the release still copies the benchmark left in the workspace from an older version. The changelog of `decision` 1.3.0 says "45.63 points over the baseline; trigger validation score 1", but both were measured on 1.2.0. `evidence.json` carries the same old numbers in `benchmark` and `trigger`. Only the exception's reason says so.

## Why it matters

A reader takes an old score for proof of the new text.

## Fix

On release, when a step holds an exception and its saved result was measured on other content, write "not measured" or name the version it came from. Check agent releases for the same fault.
