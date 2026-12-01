---
id: "TD-01M8Q250YPFJXA4DEMT2RSPRSJ"
title: "Run the release-type check on the Version Packages PR (FR-17)"
kind: "gap"
severity: "low"
status: "open"
files:
  - "package.json"
found_in:
  change: "01M8PKV33BBARJJN9CTERDS8A3"
  issue: null
  stage: "review"
found_by: "paqad-review"
session: "b19d7595-bf24-4be0-93ae-7b2105e6afef"
created_at: "2026-11-30T20:25:43.597Z"
reopened_at: null
issue: null
closed_reason: null
---

## What

FR-17 says the release-type check also runs on the Version Packages pull request. Today `release-sync.mjs mark` runs inside version-packages (fails on a major without BREAKING when the PR is built) and `release-sync.mjs release-type` runs in prepublishOnly before publish/tag/release. A hand edit of the PR's CHANGELOG is only caught at publish. Add a ci.yml step running `node scripts/release-sync.mjs release-type` on the changeset-release PR.
