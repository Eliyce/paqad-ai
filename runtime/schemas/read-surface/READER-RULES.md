# Reader rules for paqad's local read surface

paqad writes a few files on the developer's machine that any local tool may read: a status line, an
editor panel, another plugin. This folder holds one JSON Schema per file and conformance samples for
each. The schemas are generated from paqad's own writer schemas, so a file paqad writes always matches
the schema shipped in the same version.

| File             | Path                                                                             | Format id                                                           | Schema                       |
| ---------------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------- | ---------------------------- |
| HUD snapshot     | `.paqad/session/hud/<session>.json`                                              | `schema`: `paqad.hud/3`                                             | `hud-snapshot.schema.json`   |
| Heartbeat        | `.paqad/session/hud/<session>.live`                                              | `schema`: `paqad.heartbeat/1`                                       | `heartbeat.schema.json`      |
| Change record    | `.paqad/ledger/feature-evidence/<bundle>/feature.json`                           | `doc_type` `paqad.feature`, `schema_version`                        | `feature.schema.json`        |
| Stage ledger row | `.paqad/ledger/feature-evidence/<bundle>/stage-evidence.jsonl`, one row per line | `doc_type` `paqad.stage-evidence`, `schema_version`                 | `stage-evidence.schema.json` |
| Change cost      | `.paqad/ledger/feature-evidence/<bundle>/cost.json`                              | `doc_type` `paqad.cost`, `schema_version`; `schema`: `paqad.cost/1` | `cost.schema.json`           |
| Change estimate  | `.paqad/ledger/feature-evidence/<bundle>/estimate.json`                          | `doc_type` `paqad.estimate`, `schema_version`                       | `estimate.schema.json`       |

`<bundle>` is a change folder named `<issue>-<slug>-<ULID>` or `change-<ULID>`.

A session is alive only while its heartbeat's `written_at` is under 120 seconds old and, when its
`host_id` and `boot_id` match this machine's, its `pid` is a running process. On another machine or
boot only the age counts. A heartbeat with no `written_at` is not alive. paqad's own readers use this
one rule; check for the process without sending it a signal that could end it.

## The rules

1. **Read only.** Never write, rename, lock, truncate or delete any of these files or their folders.
   paqad is the only writer.
2. **Never read a temporary file.** paqad writes a sibling temporary file and renames it into place, so
   the file at the real path is always complete. Skip any name that contains `.tmp`; read only the
   paths in the table above.
3. **Ignore fields you do not know.** A minor release may add an optional field. The published schemas
   allow extra fields so your validation keeps passing; your code must not fail on them either.
4. **Check the format id and major first.** An unknown major (for example `paqad.hud/4`, or a
   `schema_version` the schema does not list) means "status unknown": show that, never an error, and
   do not guess at the fields.
5. **Treat an unknown enum value as unknown.** A new stage, state or status value may appear in a minor
   release; show it as unknown instead of failing. A new enum value is additive only under this rule;
   every other change to a field's meaning bumps the major.
6. **Times are ISO-8601 UTC strings** (for example `2026-11-30T09:00:00.000Z`).
7. **A missing file means no data**, not an error: no session has written a snapshot yet, or the change
   has no cost yet. A file that does not parse is "status unknown".
8. **Stage ledger rows are appended.** Validate each line on its own, skip a line that does not parse,
   and ignore a last line that has no trailing newline yet.

## Versions

- A breaking change to a file (a field removed, renamed, retyped or given a new meaning) bumps that
  file's major and adds a line to `CHANGELOG.md` naming the file and what a reader must change.
- Adding an optional field keeps the major.

## Validating

- The schemas are JSON Schema draft-07. Each `$id` has the form `paqad://schemas/<name>.json`; it is an
  identifier, not a web address, and nothing is hosted there.
- The schemas and samples ship in the npm package under `runtime/schemas/read-surface/`. Load them from
  the installed package.
- `samples/<name>.pass.json` validates against `<name>.schema.json` and carries one field the schema
  does not know, to show rule 3. `samples/<name>.fail.json` must fail.
- There is no reader library and no summary file: read the files above directly.
