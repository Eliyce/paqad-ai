# Skill Runtime

> **Layer:** `framework-internals` &nbsp;·&nbsp; **Confidence:** `high` &nbsp;·&nbsp; **Slug:** `skill-runtime`

## Purpose

Discovers and invokes the 27+ skills shipped under
`runtime/base/skills/**`. Skills are the smallest reusable unit of
agent behaviour (scope-check, spec-diff, adversarial-review, etc.).

## Source Footprint

- `src/skills`
- `runtime/base/skills`

## Features

_This module has no enumerated features in the map; the module itself is the unit of work._

## Why the code works the way it does

- **`audit-events.ts`.** A skill or pack that fails to load writes an event to
  `.paqad/skills/events.jsonl` instead of failing silently, kept apart from the module-map events.
  Each event carries a SHA-256 of the offending bytes (or of the pack path when there is no
  manifest) so the consumer can de-duplicate; a later successful load writes nothing, which lets
  the consumer clear its badge. Events with no project root, or whose write failed, wait in one
  shared in-process buffer that drops the oldest when full, because loaders are short-lived. A
  flush writes the buffer first so order is kept, and an event whose write throws goes back into
  the buffer.
- **`triggers: []`.** A helper only its parent skill calls declares an explicit empty trigger list, so it never loads on a classification by itself. A missing `triggers` key with no `request_routing` still fails to parse. `retest-verification` and `site-map-retest` are the two such helpers: the `pentest` and `site-map` skills are the entry points for their retest workflows.
- **`loader.ts`.** A SKILL.md with bad frontmatter is left out and recorded; it no longer fails the
  whole batch. Other errors, such as an unreadable file, still propagate.
- **`runtime-registry.ts`.** Runtime skills live in memory only and are lost on restart. A name
  that clashes with a built-in is refused so the built-in stays the default match. Registration
  parses and stores with no `await` in between, and `snapshot` builds a new list each call, so a
  snapshot taken earlier never changes.
- **`onboarding-journey`.** The driver skill for `paqad-ai onboarding`, shipped to every host with
  skills. It runs the eight steps in order through `onboarding next`, dispatches the five
  `paqad-onboarding-*` agents on Claude Code, and narrates one `**▸ paqad** ·` status line per
  step on other hosts. The documentation, rules-discovery, rule-analyzer, rule-script-generator,
  rule-script-reconciler and rules-proposer skills gained a journey mode: no questions, the
  recommended default recorded in choices.jsonl, existing rules never rewritten or removed, and
  step 7 checks staged under `.paqad/tmp/onboarding/scripts/` for `unit rule_scripts --install-check`.

## Why the shipped skill scripts work the way they do

Each skill's `SKILL.md` lists its scripts and how to call them. The scripts under
`runtime/base/skills/*/scripts/` follow one contract: lint scripts print `ok` on stdout when
clean and their issues on stderr, and exit 0 when clean, 1 when issues were found, 2 on a usage
error. The model still makes every judgment call; a script only does the deterministic part (for
example `request-classifier` fills workflow and UI, API and DB impact from keyword patterns,
while risk and scope are left to the model). The reasons below are not obvious from the code.

- **Flat criterion ids** (`acceptance-criteria-gen`, `spec-quality-review`). Only flat `AC-N`
  ids are extracted, allocated or accepted, because the spec-freeze parser reads flat ids and
  would renumber or drop a dotted `AC-N.N`. A block that passes `lint-ac-output.sh` can
  therefore never fail the freeze on shape. grep has no portable lookbehind, so the whole token is
  matched and any with a dot is dropped. A here-string, not a pipe, feeds `grep -q`, which
  avoids the SIGPIPE and `pipefail` race the script portability guard forbids.
- **Portability.** Pipelines are kept POSIX so BSD and GNU awk behave alike on macOS and Linux, and
  carriage returns are stripped so CRLF input does not break a match. YAML scalars are read
  without `yq`. `expert-notes` checks a JSON shape, so it runs in node, which paqad already
  depends on. Debian's default awk is mawk, which silently fails to match a `{n,m}` interval
  inside `match()` instead of erroring, so scripts check `length()` instead. Interval
  expressions in `grep -E` are fine. `producer | grep -q` under `pipefail` is also banned: grep
  exits on the first match, the producer dies of SIGPIPE, and the pipeline reports failure exactly
  when the pattern was found. The script portability test enforces both.
- **`analytics-instrumentation/scripts/instrument.mjs`.** The agent supplies only the event name
  and later the doc body; the slug, path, doc scaffold and tracking-call snippet are computed so
  casing variants cannot diverge and no path is hand-written. Providers are rows in a table, not
  branches. The `paqad-ai` package is imported only after the arguments are validated, so a
  usage error never depends on the built package resolving.
- **`decision/scripts/`.** `create.mjs` mints the `D-<ULID>` id, timestamps and JSON so a
  hand-picked sequential `D-N` id can never be minted, and `resolve.mjs` rejects any id not in
  that form. `create.mjs` also prints `earlier_check`, with the earlier titles and the method from
  `references/earlier-answers.md`, so listing them stays a script's job and judging them
  stays the skill's. The skill reads up to 5 in full with `paqad-ai decision check <id> --read`,
  and it only suggests: a person approves. When the printed question has a `context`, the skill shows it
  in full before it asks. Both scripts use the same code as the commands
  (`src/decisions/question-verbs.ts`). So `create.mjs` refuses an unknown category and names the
  nearest one, ties the question to the active change, and asks for a rating with `score_check`. It
  takes `--session` and `--workstream`. `resolve.mjs` takes neither and finds the change from the
  session of the host. With auto on, `resolve.mjs` refuses an answer while a step
  is left, the same as the CLI, and takes `--early <reason>`. It
  also writes the spec lines of the chosen option. It has no `--other`: use `paqad-ai decision resolve`
  for an answer in own words.
- **Rule scripts.** `rule-analyzer/scripts/analyze.mjs` imports the compiled engine through the
  package self-reference rather than calling a CLI verb. `record-conflicts.mjs` exists because a
  deterministic reconciler cannot decide that two rules contradict; the analyzer's semantic pass
  records it as `RS-CONFLICT`. `write-map.mjs` and `register-script.mjs` write the map
  through the single-writer apply path (snapshot, atomic rename, events log). `edit-rule.mjs`
  updates the map in the same operation when one exists, so the reconciler does not report a
  false `RS-RULE-ADDED` before the next analysis, and it uses the shared `cleanRuleText` so its
  hash matches the text on disk. A script whose declared binary is missing never ran, so
  `validate-script.mjs` exits 2 (deferred, re-validate on a host that has it) instead of 1
  (rejected). `reconcile.mjs` blocks on any `RS-*` drift except `RS-CACHE-INVALID`, and
  `run.mjs` exits non-zero only in strict mode when a deterministic finding blocks the stage.
- **`module-health-update/scripts/refresh.sh`.** Always exits 0. A blocked rollup (for example a
  pack with no `module_health` block) is informational: the sync pass still runs and the
  workflow reports what it could compute. Either side of the combined report is null when its
  command printed no parseable JSON.
  It runs under `set -euo pipefail` like every skill script, so the two `paqad-ai module-health`
  calls and the node step that combines them each end in `|| true`: their failure is expected and
  must not stop the script. `--help` prints only the usage text.
- **Stage recipes.** The six `paqad-<stage>-recipe` skills under `runtime/base/skills` hold each stage's method,
  and all but `paqad-checks-recipe` ship a check script run by the stage commands. The contract and the rules for
  each script are in [the workflow summary](../../feature-development-workflow/index/summary.md).
- **Strict mode in skill scripts.** The skill-authoring rule that asks for `set -euo pipefail` at
  the top of a shell script (RL-aa4e) is checked only on scripts under `skills/<name>/scripts/`,
  and never on files under `node_modules/` or `__fixtures__/`. Hook scripts stay best-effort on purpose
  (decision D-01M5C7QPRZVC3TWZ21X9ZGEJ23), so the rule does not check them.

## Authority

The single source of truth for this module's identity, slug, feature names, and source paths is
[`docs/instructions/rules/module-map.yml`](../../../instructions/rules/module-map.yml). If anything
in this page disagrees with the map, the **map wins** — update the map first, then regenerate this
page via `create module documentation`.

## How to Update These Docs

1. Edit `docs/instructions/rules/module-map.yml` if the module or feature names changed.
2. Run `create module documentation` in your AI agent (Claude Code, Codex, Cursor, …).
3. Review the regenerated business + technical pages per feature.

## Related

- Module registry: [`docs/instructions/registries/modules.md`](../../../instructions/registries/modules.md)
- Stack overview: [`docs/instructions/stack/overview.md`](../../../instructions/stack/overview.md)
- Architecture overview: [`docs/instructions/architecture/overview.md`](../../../instructions/architecture/overview.md)
