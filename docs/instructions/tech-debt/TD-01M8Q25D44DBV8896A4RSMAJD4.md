---
id: "TD-01M8Q25D44DBV8896A4RSMAJD4"
title: "Bundle link repoint: rename over an existing junction fails on Windows"
kind: "bug"
severity: "medium"
status: "open"
files:
  - "runtime/hooks/lib/bundle-session.mjs"
found_in:
  change: "01M8PKV33BBARJJN9CTERDS8A3"
  issue: null
  stage: "review"
found_by: "paqad-review"
session: "b19d7595-bf24-4be0-93ae-7b2105e6afef"
created_at: "2026-11-30T20:25:56.060Z"
reopened_at: null
issue: null
closed_reason: null
---

## What

repointBundleLink (runtime/hooks/lib/bundle-session.mjs:50) swaps with renameSync(temp, link). On POSIX renaming a symlink over a symlink is atomic. On Windows the link is a junction (a directory); MoveFileEx with replace fails when the destination is a directory, so after the first plugin update the repoint returns false every session and the link stays on the old version folder (no FW-4 warning while that folder still exists). No Windows test covers it. Fix: on win32 remove-then-create (accepting a short gap) or retarget the junction in place, and test on the Windows CI leg.
