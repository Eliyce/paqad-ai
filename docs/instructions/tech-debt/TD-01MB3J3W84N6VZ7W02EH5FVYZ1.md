---
id: "TD-01MB3J3W84N6VZ7W02EH5FVYZ1"
title: "An interrupt during a running continue can leave no trace"
kind: "bug"
severity: "low"
status: "open"
files:
  - "src/stage-evidence/usage-stop.ts"
found_in:
  change: "01MB3CMQSR8FEEYSEYHJE4N089"
  issue: "944"
  stage: "development"
found_by: "paqad-development"
session: "065b7456-4496-427d-a12f-e9d5a6405b41"
created_at: "2026-12-30T13:27:00.059Z"
reopened_at: null
issue: null
closed_reason: null
---

## What

A user interrupt that lands while a continue still runs can leave no trace, so a later `continue paqad` can answer `already resumed` although the person interrupted the stage. Reproduced on the source with injected times in these cases:

- **A stage agent is live.** An interrupt then stores no stop by design. A continue that started before it cannot see it, takes its claim, and later continues say `already resumed`.
- **`paqad-ai resume --continue` runs while an older stop is stored.** The command writes no `last_prompt_at`, because that field is the start time of the prompt hook. The second interrupt is dropped as already recorded, the command clears the first stop and keeps its claim. The host's own auto-resume after a usage limit (`quota_auto_resume_fired`) behaves the same: a usage limit is stored, the auto-resume starts a continue, Esc lands during it, the Esc is dropped and later continues say `already resumed`.
- **The interrupt is written before the prompt hook of `continue paqad` has written its start time**, while an older interrupt is stored. The result is the same.
- **An ordinary prompt clears the second interrupt before the slow continue takes its claim.** The continue then finds no stop and keeps the claim.

Each case needs an interrupt, and in the last one also a prompt, within the moments a continue runs. Another interrupt after the continue has finished repairs it. A new start of the stage repairs it only once the session that continued is gone.

Possible fix: store the time of the last user interrupt per change and stage, apart from the stop, also when no stop is stored. A continue that started before that time takes no claim. Two interrupts with no prompt between must then still keep the first stop, and the rule that such a second interrupt leaves the stop file unchanged has to be changed or the time kept in another file.
