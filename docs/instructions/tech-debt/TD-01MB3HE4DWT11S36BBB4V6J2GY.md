---
id: "TD-01MB3HE4DWT11S36BBB4V6J2GY"
title: "The terminal and the Ledger can still show live work during a stop"
kind: "bug"
severity: "low"
status: "open"
files:
  - "runtime/claude-plugin/mod/desktop-view.ts"
  - "runtime/claude-plugin/mod/instruments.ts"
  - "runtime/claude-plugin/mod/ship.ts"
found_in:
  change: "01MB3CMQSR8FEEYSEYHJE4N089"
  issue: "944"
  stage: "documentation_sync"
found_by: "paqad-documentation-sync"
session: "065b7456-4496-427d-a12f-e9d5a6405b41"
created_at: "2026-12-30T13:15:07.532Z"
reopened_at: null
issue: null
closed_reason: null
---

## What

While a usage limit or an interrupt leads the band, the Desktop band is drawn still, but three other places can still show live work from the last snapshot:

- The terminal's ship line can say `editing`. `shipRail` in `runtime/claude-plugin/mod/ship.ts` reads an open development, checks or documentation stage as the current Edit step and does not look at the stop.
- The terminal's High Table line can say `chief is ruling`. `tableStatus` in `runtime/claude-plugin/mod/instruments.ts` reads the chief's `writing` state and does not look at the stop.
- The Ledger's High Table tab still animates writing seats and a ruling chief. The Ledger in `runtime/claude-plugin/mod/desktop-view.ts` uses the unchanged snapshot, and `tableRing` in `strip.ts` pulses or spins those states.

Found by reading the source. The headline and the stage status are right, so the effect is small.

Possible fix: use the same stilled snapshot (`withoutLiveWork`) and delivery rail for the terminal and the Ledger while the stop is the drawn headline.
