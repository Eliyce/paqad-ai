---
id: "TD-01MB9NW9TDATY0GHVEXR6WS2B5"
title: "skill improve picks the generated copy of a shipped recipe, so the gate rejects its record"
kind: "bug"
severity: "medium"
status: "open"
files:
  - "src/authoring/completion.ts"
  - "src/authoring/stages/release.ts"
found_in:
  change: "01MB8AM73JP9BFXGCTS4BVXRKC"
  issue: "965"
  stage: null
found_by: "orchestrator"
session: "b6947f17-ac3f-45c0-ae86-31c18d7776a9"
created_at: "2027-01-01T22:28:12.701Z"
reopened_at: null
issue: null
closed_reason: null
---

## What

In this repository, `paqad-ai skill improve <name>` on a recipe skill picked the generated copy in `.agents/skills/<name>` instead of the shipped one in `runtime/base/skills/<name>`. The release then wrote a record that names the generated folder, printed success, and the completion gate rejected the record because it looks for the shipped folder. Seen on `paqad-planning-recipe` and `paqad-specification-recipe`. Passing `--source runtime/base/skills/<name>` when improve starts avoids it.

## Why it matters

The release says it worked, but the gate still says the skill never went through its checks, and nothing points at the wrong folder. Where the two copies differ, the wrong one would be measured and released.

## Fix

Look in `runtime/` first when it holds a skill of that name, and let the gate's message name the folder it expected and the one it found.
