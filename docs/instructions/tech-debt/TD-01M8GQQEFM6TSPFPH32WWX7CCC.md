---
id: "TD-01M8GQQEFM6TSPFPH32WWX7CCC"
title: "Expert notes refuse the word macOS as not plain language"
kind: "bug"
severity: "low"
status: "open"
files: []
found_in:
  change: "01M8GN3RJK86VESDBZ8WPJQFBX"
  issue: "924"
  stage: "development"
found_by: "orchestrator"
session: "a8be72ef-5b2c-4cd8-b2a2-0ce5c37b60af"
created_at: "2026-11-28T09:28:06.348Z"
reopened_at: null
issue: null
closed_reason: null
---

## What

## What happens

`paqad-ai spec pipeline experts notes` refused an expert note because a question option said "macOS", calling it not plain language. Three seats building the OpenAI plugin had to rewrite "macOS" as "Mac" before the note recorded.

## Expected

Operating system and product names (macOS, Windows, Linux) pass the plain-language check. They are plain words to every reader, not code symbols.

## Where

The plain-language and voice check the `experts notes` verb runs on note text. Add an allow-list for common platform names, with a test that a note naming macOS records.
