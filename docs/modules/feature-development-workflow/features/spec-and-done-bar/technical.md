# Feature Spec & "Done" Bar — Technical

> **Slug:** `spec-and-done-bar`

## Source footprint

| Concern | Location |
|---|---|
| Structured spec types | `src/core/types/feature-spec.ts` |
| Spec JSON schema | `src/validators/schemas/feature-spec.schema.json` (registered as `feature-spec` in `src/validators/validator.ts`) |
| Sidecar builder | `src/spec/feature-spec-builder.ts` |
| Freeze gate | `src/spec/spec-freeze.ts` |
| Frozen spec in the feature bundle | `src/feature-evidence/artifacts.ts` (`writeFeatureSpecification`, writes `specification.json`) |
| Freeze CLI verb | `src/cli/commands/spec.ts` (`paqad-ai spec freeze`) |
| Choice list and sources | `src/spec/spec-choices.ts`, `src/spec/choice-blockers.ts` |
| Choice search | `src/spec/choice-search.ts`, `src/spec/choice-record.ts`, `src/spec/search-facts.ts`, `src/spec/search-blockers.ts` |
| Spec lines an answer writes | `src/spec/answer-lines.ts`, `src/spec/answer-text.ts`, `src/spec/choice-answers.ts` |
| Choice lines in the report, receipt and sign-off | `src/spec/choice-lines.ts` |
| Search CLI verbs | `src/cli/commands/spec-choices.ts` (`paqad-ai spec choices brief` and `record`) |
| "Done" bar | `src/spec/definition-of-done.ts` |
| Spec decision packets | `src/spec/spec-decisions.ts` |
| Decision categories | `src/planning/decision-packet.ts` (`spec.change`, `spec.contradiction`) |
| Stage strictness | `src/pipeline/feature-development-policy.ts` (`require_spec_signoff`) |

## The spec object

The human-readable spec markdown stays the source of truth. You can write it anywhere (a scratch
file under the git-ignored `.paqad/tmp/` works well) and hand it to `spec freeze`.
`buildFeatureSpec()` derives a validated structured spec from that markdown, never hand-maintained,
by extending the compliance obligation extractor:

- **behaviour** — functional + non-functional obligations, rendered `FR-n: …` / `NFR-n: …`.
- **acceptance_criteria** — reuse the `VerificationCriterion` shape (`AC-n`, given/when/then,
  `proof_type`). Dotted ids collapse to a flat `AC-n`; numbered-list criteria get sequential ids.
- **invariants** — author-written `INV-n` lines plus rule-sourced suggestions, each `confirmed: false`
  until a human signs off.

The schema sets `additionalProperties: false`, so typos are rejected like every other paqad schema.

## Freeze

`evaluateSpecFreeze(spec, review, checks)` returns `{ can_freeze, blockers }`. A spec freezes only when all three
sections are present, every acceptance criterion has a `proof_type`, no open questions remain, every
invariant is human-confirmed, no *critical* spec-review defect is still open, every choice has a proven
source, and the search for left-out choices is done. `freezeSpec()` stamps
`{ frozen_at, spec_hash, signed_off_by }` and throws on any blocker. `isFrozenSpecStale()` detects when
the source markdown changed after freeze.

The `specification` stage carries framework-owned strictness `require_spec_signoff: true` (escalation
`missing_spec_signoff: stop`). Like every `require_*` flag it is merge-safe — a project override cannot
downgrade it. The `fast` lane omits the specification stage. A spec that is frozen there still needs its choice list and search.

The agent runs the freeze mid-turn via the CLI: `npx paqad-ai spec freeze <spec-file>
--signed-off-by <name> --confirm-invariants` wires `buildFeatureSpec → evaluateSpecFreeze → freezeSpec
→ writeFeatureSpecification`. It prints every blocker and exits non-zero (nothing written) when the
spec is not freezable. On a clean spec it writes two files into the active feature's bundle: the
frozen `specification.json`, and `spec.md`, which is your signed markdown copied byte for byte with
the shared header in its front matter, so `spec_hash` still checks out after you delete the scratch
copy. The old `.paqad/specs/` sidecars are no longer written. The
`--confirm-invariants` flag is the operator's sign-off act — without it, unconfirmed invariants stay
blockers so a freeze is never implied. The verb only invokes the engine; it reimplements no freeze logic.

## A source for every choice

The spec lists each choice it makes, technical ones too, one per line:

- `CH-1: <the choice>. Source: D-<id>, <option key>.`
- `CH-2: <the choice>. Source: request, "<the exact words of the request>".`
- `CH-3: <the choice>. Source: RL-<rule id>.`

With nothing to list, it holds one line: `No choices: <why>`. This holds on every lane and for a
`--manual` freeze. No option turns it off.

The freeze checks each line and names every problem on its own line: no source, a decision that is
unknown, open or overruled, a wrong option key, words that are not in the saved request, a rule the
project does not have, a number used twice, or a list together with a "No choices:" line. With no
list at all it prints the three forms, how to save the request and how to run the search. A refused
freeze changes nothing. A spec that was already frozen is not asked for a list or a search.

## The search before the freeze

When everything else passes, the freeze asks for a search by `paqad-choice-finder`, an agent that
did not write the spec. The specification agent hands back and the main session starts the finder.

1. `paqad-ai spec choices brief <spec-file>` prints the saved request, the spec lines, the listed
   choices, the text of each chosen option and what counts as a choice.
2. The finder writes `.paqad/tmp/high-table/choices.json` and runs
   `paqad-ai spec choices record` on it. It gives a verdict on each request quote (`yes`, `no`,
   `unsure`) and on each named decision (`same`, `differs`, `unsure`), and lists each choice nobody
   decided with two to four options. Exactly one option is what the spec does now.
3. The result is saved whole or refused whole, as `choices.json` in the change's bundle. Once saved, the
   result file under `.paqad/tmp/` is deleted. When the result is refused the file stays, so the
   finder can fix it and run the command again. A file outside `.paqad/tmp/` is never deleted.
   Each brief takes one saved result. A second result needs a new brief.
4. Each found choice becomes a rated question, masked for email addresses and keys. Two findings on
   the same spec line wait for each other. All questions are asked in one second round.
   A decision file is shared, so a question, an option name or its description is refused when it
   repeats a listed request quote of four words or more. The finder says it in its own words.
5. Each answer writes its exact spec lines and a `CH-` line that names the decision. The same freeze
   command then passes, with no new search for those lines. A line that an answer replaced and
   someone puts back by hand is searched again. So is a line the answer wrote and someone changed.

The freeze stays refused while a found choice is open, a quote has no `yes`, or a decision has no
`same`. Any other edit after the search needs a follow-up search of just the changed lines. There are two of
those at most, and then the refusal quotes the changed line: put it back, or ask it as a question.
Changes in blank lines, spaces at line ends and line breaks do not count. A changed request starts a
new full search.

After such an edit, the follow-up search also judges these again:

- Every decision the list names, also one that was `same` before.
- A request quote when its `CH-` line or its words changed, when its verdict was not `yes`, or when
  the spec words it was judged on are gone. Any other quote keeps its `yes`.

The decision of a found choice can get lost: its file is missing or cannot be read. The freeze then
stays refused. Put the file back, or run `paqad-ai spec choices brief` to ask the question again.
It then opens a new question and prints only `asked_again` with the new ids. No search is due in that
run. When the spec line is gone, the choice is closed and no question is asked. A decision file that
the spec names itself and that cannot be read must be put back.

The finder needs an id the start hook saved, and it must not have worked on the spec or raised a
decision it judges. After two runs with no saved result the spec stays open and the person is told.
Nobody else does the search. On a host without separate agents the spec writer searches. That search is saved as not
separate, a person confirms the list with the sign-off (`--signed-off-by <name>`), and auto never
takes those questions.

The frozen spec, the receipt, the report and the sign-off show every choice with its source, and
whether the search was separate. When the AI signs, its sign-off is a decision file that git tracks.
That file leaves out the request quotes, the search verdicts, the text of lines added after the full
search and the text of what was read as settled. For the last two it gives only the number. All of
it stays in the local record.

An answer that is overruled before the freeze takes its lines out and puts the new ones in. When that
brings back the line of a found choice that was closed, its question is asked. After
the freeze it opens the existing spec change question.

## The "done" bar

`isDone({ gates_passed, acceptance_criteria, findings })` returns `done` only when gates pass, every
acceptance criterion's proof passes, and no confirmed non-taste finding remains. Findings of kind
`taste` never flip the bar — they are recorded for triage. `renderDefinitionOfDone()` renders the
checklist and names the failing gate / acceptance criterion / finding.

## Spec-lifecycle decisions

`buildSpecChangePacket()` and `buildSpecContradictionPacket()` produce Decision Packets in the new
`spec.change` and `spec.contradiction` categories. The change packet recommends "update and re-freeze";
the contradiction packet offers "fix code" / "change spec" with **no** recommendation — the agent never
silently resolves a contradiction.

## Why the code works the way it does

- **`feature-spec-builder.ts`.** The sidecar is always derived from the markdown so it cannot
  drift. A `## Non-goals` section is optional and the field is set only when it has entries, so a
  spec without it builds exactly as before. Analytics `AC-TRACK-<slug>` ids are kept as written so
  the event, criterion and doc promise survives into freeze and traceability.
- **`spec-freeze.ts`.** The review that gated a freeze is folded into the frozen record, so the
  evidence travels with the spec instead of living in a separate hand-made file. Resolved defects
  are left out of the kept counts, matching the freeze rule.
- **`spec-change-guard.ts`.** It compares the current markdown hash with the one taken at freeze,
  so it has no detector to misfire and needs no opt-in, and it is inert when no frozen spec
  exists. It mints at most one `spec.change` pause and the decision-pause gate blocks the next
  edit, never the current one. It never adds a second pause on top of an open one, does not
  re-ask a resolved one, skips a run when the source cannot be read, and declines silently at the
  cap or on a store error. For a bundle's `spec.md` the front matter is not part of the hash.
- **`spec-decisions.ts`.** The packet copy follows the decision copy lint (approved verbs, the
  fixed preview and trade-off openings, no em dashes) so it can be written through
  `DecisionStore.writePending`. A contradiction offers "fix code" or "change spec" with no
  recommendation, so the agent never settles one quietly.
