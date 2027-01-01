# Project Dashboard & Status Commands

> **Layer:** `cli-commands` &nbsp;·&nbsp; **Confidence:** `high` &nbsp;·&nbsp; **Slug:** `cli-dashboard`

## Purpose

Answer one question without making the user dig through `.paqad/`: **"where am I
on this project?"** `paqad-ai dashboard` is the living single-pane web view of
everything the framework knows — health, drift, approvals, trust, automation —
and `paqad-ai status` is the same data as a one-shot, LLM-friendly snapshot for a
terminal or an agent. Both read from one report builder, so the web view and the
printed report can never disagree.

## Commands

```
paqad-ai dashboard [--port <n>] [--host <addr>] [--no-open] [--no-watch] [--read-only] [--quiet]
paqad-ai status [--json] [--verdict]
```

| Flag (`dashboard`) | Default | Meaning |
| --- | --- | --- |
| `--port` | `4317` | Server port; auto-increments if occupied. |
| `--host` | `127.0.0.1` | Bind address (local-first by default). |
| `--no-open` | open | Do not launch the browser automatically. |
| `--no-watch` | watch | Disable live reload on `.paqad/` changes. |
| `--read-only` | off | Disable **every** mutation endpoint — for shared or CI usage. |
| `--quiet` | off | Suppress non-essential stdout. |

`status` prints the same report as Markdown (default) or `--json` for piping
into an agent or another tool. When a security or design review is
shown in the HUD, `status` also prints `<Word>: <headline>` (for example `Security review: Stage 4
of 8 · ...`) with the lead count and gaps, and `status --json` carries the same review object. `status --verdict` prints the verdict word and its reasons
from this session's HUD verdict record (session from `--session`, `SE_SESSION` or
`CLAUDE_SESSION_ID`); with no record it says so and why, so a closing message can be checked
against the recorded verdict.

## The management rule (load-bearing)

The dashboard is allowed to be a control surface only within one boundary, and
every endpoint is built to respect it:

- **The web edits settings and content** — delivery policy, instruction files,
  RAG config, design tokens, the decision contract, the module map. These go
  through the audited write pipeline (allowlist → hash guard → atomic write →
  audit row).
- **The prompt does the work** — running a workflow, generating module docs, or
  executing a verification pass stays an agent action. The web never silently
  runs the agent's job.
- **Evidence is view-only** — the Trust area (evidence timeline, DSSE receipt
  cards, AI-BOM) is read and export, never edit. Provenance you can rewrite is
  not provenance.

`--read-only` collapses all three to read so the dashboard is safe to expose on
a shared box or in CI.

## Seven-area IA

The view is organised as **Pulse · Approvals · Trust · Build · Automation ·
Knowledge · Setup**, with a comprehension layer over the raw data — ownership
badges (who edits this: web / prompt / evidence), one-line "why" sentences, why
drawers, and honest empty states. Scoring in phase 1 is **existence + freshness
only** — no content-quality heuristics. The graph view is one section inside the
dashboard, reached through the shared `graph-ui` bundle via a hash router.

## Source Footprint

- `src/cli/commands/dashboard.ts` — the HTTP + SSE server launcher.
- `src/cli/commands/status.ts` — the one-shot Markdown / JSON printer.
- `src/dashboard/report.ts`, `src/dashboard/types.ts` — the single report builder
  every surface reads.
- `src/dashboard/collectors/**` — per-section collectors (health, drift,
  approvals, trust, module map, rules, workflows, …).
- `src/dashboard/scoring/**` — freshness / presence / band primitives.
- An answer in Approvals is also accepted while auto still has steps left. The decision file then
  says it was early, which step was left, and that a person is proven. An option's exact spec lines
  show on its card, and the answer writes them.
- `src/dashboard/approvals.ts` answers a decision directly, so it needs no earlier-answer check,
  and logs how a suggestion turned out. Each waiting question carries stars, the weakest point, a
  comparison of the lenses where the options differ, `Recommended by <display name>` on the first
  option that reaches 4 stars, and `Below the bar` or `best of these` below it. A stored score that
  does not match its five answers shows no stars. An answer from the screen is recorded as a person,
  never as AI, and the first recorded answer wins.
- `src/dashboard/approvals.ts`, `trust.ts`, `inventory.ts` — the approvals inbox,
  the read-only trust area, and the web/prompt/evidence classification.
- `src/dashboard/write-pipeline.ts` and the `config-*.ts` editors — the audited
  mutation path behind the web editors.
- `graph-ui/src/views/**`, `graph-ui/src/components/**` — the React 19 frontend
  (Pulse, Approvals, Trust, Area views + section components).

## Boundaries

This module **owns** projecting `.paqad/` state into a report and serving it, plus
the audited config-write path. It does **not** own the underlying engines
(verification, evidence, module map, delivery) — it reads their on-disk output and
writes back only the settings/content they accept. It does not run the agent's
work and does not mutate evidence.

## Why the code works the way it does

The reasons below are not obvious from the code, grouped by file in `src/dashboard/`.

- **Mutations (`approvals.ts`, `ops-jobs.ts`, `packs-config.ts`, `config-*.ts`).** Every
  mutation goes through the same store or core function the agent and the CLI use, and adds an
  `actor="dashboard"` audit line, so a web action is indistinguishable from a CLI one. A module
  decision accepted here is only a state change; the map edit is still applied on the agent's
  next run. Ops jobs are in-memory, one running job per action, and the heavy flows (`update`,
  `refresh-stack`, `regenerate-registries`) are deliberately left out. A job error sends only its
  first line to the browser. A pack name is checked against a safe pattern before any path is
  built from it. Placeholder design tokens are an expected state, and a failure to regenerate the
  derived docs is reported, never thrown, so it cannot mask a successful save.
- **`write-pipeline.ts`.** Every file write checks the allowlist (`docs/instructions/**` plus the
  named config files, checked before the dotfile rule because those names start with a dot),
  compares a content hash for concurrent edits, writes through a temp file and rename, and audits.
  The root is canonicalized (macOS tmpdir sits behind `/var` to `/private` symlinks) and a
  symlinked target or parent that escapes the root is rejected. No agent sync code is needed: a
  write under `docs/instructions/{stack,design-system,workflows}` already invalidates the
  agent-entry sentinel. Rule files are not part of the entry load; the rule contract is tracked
  by `rules-loaded.json`.
- **`config-profile.ts` and `config-rag.ts`.** The canonical form is validated, so a legacy shaped
  payload cannot bypass the schema. Framework knobs are synced to `.paqad/.config`, and the RAG
  write is scoped to the intelligence section so other `.config` keys are never touched. The RAG
  write iterates a static key list, never client-sent names. A RAG status read never creates an
  embedding provider, so a GET never touches the network.
- **`config-module-map.ts`.** A map the reconciler would coerce into an empty identifier is
  rejected, so the dashboard never saves a map whose findings cannot be attributed.
- **`collectors/project-profile.ts`.** It parses the YAML itself instead of calling
  `readProjectProfile`, which can rewrite a legacy file, breaking the read-only contract. MCP
  servers are only recommendations; paqad configures none, so the card never says it did.
- **Collectors reading evidence.** Decisions and delivery are read from the session ledger, not by
  scanning folders; the folders stay as the gate's working copy and are written together.
  Receipts, evidence, the AI-BOM, rule findings and the onboarding checklist's first gate are read
  from the union of the per-feature bundles. Rule drift stays in the reconciler's cache, because
  drift describes the project, not a change. Packs and patterns are read from `~/.paqad/` first,
  with the older `~/.paqad-ai/` as a fallback. A proposed module decision past its TTL counts as
  expired even before the sweep runs. The module-health stale flag uses the same 14-day window as
  the rollup.
- **`architecture.ts`.** The chunk index can be several megabytes, so it is scored on existence,
  size and freshness only, never parsed on each refresh.
- **`server.ts`.** Every mutation requires an onboarded project, is refused in `--read-only` mode,
  needs a loopback Host header (DNS rebinding guard) and, when a browser sends one, a same-origin
  Origin; `Origin: null` counts as foreign. A layout written by a newer paqad is refused with a
  409 instead of being overwritten. A stale hash returns a 409 with the current content for a
  side-by-side diff. Only the first line of a known error crosses the boundary. The resolve route
  accepts both `D-<ULID>` and the older numeric `D-<n>` ids. The graph API is mounted outside the
  mutation guard so a write to it falls through to 404, and extraction runs on the first request,
  never at boot. The SIEM download is byte-identical to `paqad-ai audit export`, and a non-empty
  export ends in a newline.
- **`trust.ts`, `export-packet.ts`, `snapshot.ts`.** Evidence is read-only by design. With no
  whole-project chain, each receipt card is verified on its own; a newer receipt is sealed only
  while the `evidence.jsonl` lines it covers still hash to its `evidence_sha256`. Exports and
  snapshots are self-contained HTML (inline styles, no scripts) so they render with the server
  stopped. A skipped gate is grey, never the amber "needs a look".
- **`status.ts` and the onboarding journey.** While an onboarding journey is open (running,
  paused, failed or abandoned), the plain-text `paqad-ai status` prints the journey instead of the
  feature card: `paqad · Onboarding · <headline>`, one `<mark> <label>` line per step, then the
  alt text that names every step's state in words.

## Authority

The single source of truth for this module's identity, slug, feature names, and
source paths is
[`docs/instructions/rules/module-map.yml`](../../../instructions/rules/module-map.yml).
If anything here disagrees with the map, the **map wins** — update the map first,
then regenerate this page via `create module documentation`.

## Local status and resume commands

- `paqad-ai status` reads the same published read files as the band, so terminal and band never disagree. When a stage was stopped, the first line is `paqad · Interrupted at <stage> · say "continue paqad"`, or the usage-limit sentence. An interrupt whose change closed, or whose stage ended or started again, is not printed.
- `paqad-ai prune [--dry-run] [--json]` removes old session files and ledger bundles under the `housekeeping.*` settings; a daily pass runs the same rule automatically. Checkpoint refs are kept while their change is open or paused in any worktree, removed once closed in some worktree, and an orphan ref is kept when worktrees cannot be read, else removed past `ledger_keep_days` from the later of ULID time and commit time; a lane running in any worktree blocks the run. Why: `.paqad` grew without bound.
- `paqad-ai estimate [--json]` prints the time and cost range for a full lane from past changes (minimum 5; fewer prints no number rather than a guess).
- `paqad-ai resume --feature <ref> --continue` continues a lane stopped by a usage limit or an interrupt in one step: it restarts only the open stage on the working tree as it is, lists the files that differ from the last stage checkpoint and restores none. Continue is single-flight per change across sessions, and a stop event for a run a continue already cleared is dropped (judged by run count, not the clock).
See [`docs/local-status-and-resume/REQUIREMENTS.md`](../../../local-status-and-resume/REQUIREMENTS.md) for the requirement ids.

## Related

- Evidence ledger + receipts (the Trust area's data): [`evidence-ledger`](../../evidence-ledger/index/summary.md)
- SIEM export of the same ledger: [`cli-audit`](../../cli-audit/index/summary.md)
- Project graph (shares the `graph-ui` bundle): [`cli-graph`](../../cli-graph/index/summary.md)
- Architecture overview: [`docs/instructions/architecture/overview.md`](../../../instructions/architecture/overview.md)
