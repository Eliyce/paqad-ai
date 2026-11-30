# Health & Diagnostics Commands

> **Layer:** `cli-commands` &nbsp;·&nbsp; **Confidence:** `high` &nbsp;·&nbsp; **Slug:** `cli-health`

## Purpose

Validate that the framework's generated artifacts, copied instructions,
docs, and module ledger are intact and current, and list the MCP servers recommended for the stack.

## Source Footprint

- `src/cli/commands/doctor.ts`
- `src/cli/commands/module-health.ts`

## Features

- [paqad-ai doctor](../features/doctor/business.md)
- [paqad-ai module-health](../features/module-health/business.md)

## Authority

The single source of truth for this module's identity, slug, feature names, and source paths is
[`docs/instructions/rules/module-map.yml`](../../../instructions/rules/module-map.yml). If anything
in this page disagrees with the map, the **map wins** — update the map first, then regenerate this
page via `create module documentation`.

## How to Update These Docs

1. Edit `docs/instructions/rules/module-map.yml` if the module or feature names changed.
2. Run `create module documentation` in your AI agent (Claude Code, Codex, Cursor, …).
3. Review the regenerated business + technical pages per feature.

## Liveness and checkpoint checks (S2, S4)

`paqad-ai doctor` now tells a crashed session from a live one: `src/health/heartbeat-liveness.ts` matches the heartbeat's `pid` and `boot_id` (`heartbeat-identity.ts`) against the machine and falls back to the age rule (60 s fresh / 120 s stale) only when they cannot be checked. `heartbeat-files.ts` lists heartbeat files, `hud-attachment.ts` reports whether the band is attached, and `checkpoint-refs-check.ts` reports the local checkpoint refs under `refs/paqad/checkpoints`. Why: the age rule alone called a long tool call a crash. See [`docs/local-status-and-resume/REQUIREMENTS.md`](../../../local-status-and-resume/REQUIREMENTS.md) for the requirement ids.

## Related

- Module registry: [`docs/instructions/registries/modules.md`](../../../instructions/registries/modules.md)
- Stack overview: [`docs/instructions/stack/overview.md`](../../../instructions/stack/overview.md)
- Architecture overview: [`docs/instructions/architecture/overview.md`](../../../instructions/architecture/overview.md)
