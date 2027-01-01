---
id: "TD-01MB9NRZFD48SWKBVY9JMSE988"
title: "The planning agent scored 0.33 against 0.95 and was never measured again"
kind: "follow-up"
severity: "medium"
status: "open"
files:
  - ".paqad/authoring/agents/paqad-planning/evidence.json"
  - "runtime/claude-plugin/agents/paqad-planning.md"
found_in:
  change: "01MB8AM73JP9BFXGCTS4BVXRKC"
  issue: "965"
  stage: null
found_by: "orchestrator"
session: "b6947f17-ac3f-45c0-ae86-31c18d7776a9"
created_at: "2027-01-01T22:26:23.809Z"
reopened_at: null
issue: null
closed_reason: null
---

## What

The `paqad-planning` agent passed all three trials on 1 of 3 cases, a score of 0.3333 against the bar of 0.95. This is the score of the agent, not of the planning recipe skill.

On the fast tier:

- `brief-carries-read-list`: 3 of 3.
- `missing-change-ref`: 0 of 3.
- `shortened-brief-full`: 2 of 3.

The changelog shows the same number on every release since 1.2.0, so the score of today's text is unknown. The agent ships under an owner exception of 5 November 2026: sample runs for now, full measurement later.

## Why it matters

A planning agent that gets no change reference should stop and ask for it. The trials say it does not.

## Fix

Run the three cases again on the current text with `paqad-ai agent eval plan paqad-planning`. Fix `missing-change-ref` first. Done when the score is 0.95 or more, or the owner accepts a lower bar.
