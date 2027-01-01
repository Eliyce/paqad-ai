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
| Question about a line after the search | `src/spec/asked-lines.ts`, `src/spec/asked-context.ts` (what the question shows) |
| Copied request words in shared files | `src/spec/request-words.ts` |
| Spec lines an answer writes | `src/spec/answer-lines.ts`, `src/spec/answer-text.ts`, `src/spec/choice-answers.ts` |
| Choice lines in the report, receipt and sign-off | `src/spec/choice-lines.ts` |
| Search CLI verbs | `src/cli/commands/spec-choices.ts` (`paqad-ai spec choices brief`, `record` and `ask`) |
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
   A question that repeats words of the request is refused (see
   [request words in shared files](#request-words-in-shared-files)).
5. Each answer writes its exact spec lines and a `CH-` line that names the decision. The same freeze
   command then passes, with no new search for those lines. A line that an answer replaced and
   someone puts back by hand is searched again. So is a line the answer wrote and someone changed.

The freeze stays refused while a found choice is open, a quote has no `yes`, or a decision has no
`same`. Any other edit after the search needs a follow-up search of just the changed lines. There are two of
those at most. After that, a change is settled by a question (see
[the way out after the last search](#the-way-out-after-the-last-search)).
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

A finding that waits is asked once the question it waits for is answered. When the work stopped
between the two, the next `paqad-ai decision`, `spec choices` or `spec freeze` command on an open
spec asks it, or closes it when its spec line is gone. When the question it waits for is itself lost,
`paqad-ai spec choices brief` asks the waiting one too.

The finder needs an id the start hook saved, and it must not have worked on the spec or raised a
decision it judges. After two runs with no saved result the spec stays open and the person is told.
Nobody else does the search. On a host without separate agents the spec writer searches. That search is saved as not
separate, a person confirms the list with the sign-off (`--signed-off-by <name>`), and auto never
takes those questions. The same holds for every question from `spec choices ask`, on every host. A command
the script knows comes from an agent cannot save an answer to either kind. If a stopped
agent still counts as running, a person can answer in Approvals.

When `choices.json` is damaged, the spec counts as not searched.

The frozen spec, the receipt, the report and the sign-off show every choice with its source, and
whether the search was separate. When the AI signs, its sign-off is a decision file that git tracks.
That file, and the receipt file the HUD shows, leave out the request quotes, the search verdicts, the text of lines added after the full
search and the text of what was read as settled. For the last two they give only the number. All of
it stays in the local record and the report.

### The way out after the last search

`paqad-ai spec choices ask [file]` asks about one spec line or one choice. The answer settles it with
no new search. Every refusal that needs it names the command.

1. Without a file it prints the changed lines, the removed lines, the listed choices and what to write.
2. The file holds one question. Give `choice_id` for a `CH-` line, `spec_words` for a changed or
   removed line, or both. Exactly one option is what the spec does now. Every other option gives the
   spec lines it writes. An edit that changes nothing is refused.
3. `paqad-ai spec choices ask <file>` opens a rated question and prints its id as `asked`. A file
   under `.paqad/tmp/` is deleted once the question is open.
4. The answer writes its lines. With a `choice_id` it replaces that `CH-` line, so the decision becomes
   its source. Without one it adds a new `CH-` line. Then run the same freeze again.

The context of the question shows what the answer settles:

- the changed or removed line it asks about;
- the `CH-` choice it replaces, with its number;
- the decision behind that choice, the option it took, and whether a person or the AI answered it. When
  that decision has no saved answer, the context says so;
- every other changed or removed line that an option edits or gives back.

Only a person answers, also with auto on. The main session asks and saves the answer. The script stops
an agent it can recognize, but it cannot prove that a person gave the answer the main session saves.

When the replaced decision has a category that is always sensitive, the new question keeps that
category. Otherwise it is `intake.requirement`.

It works for a changed or removed line, for a quote or a decision with no good verdict, and for a
`CH-` line whose source does not hold. A line that is not a `CH-` line can also be put back as it was.
An open question must still be answered, and a lost decision file must still be put back.

For a `CH-` line the command also works while searches are left. It is refused when:

- the spec was not searched yet, or it is frozen;
- the saved request changed;
- the spec changed and a search is left for it;
- an open question already asks about that line;
- the choice finder runs it.

### Request words in shared files

Git tracks decision files, so a question must not copy the request. The check looks at each request
quote the spec lists. Capital letters and punctuation between the words do not matter.

- A quote of four words or more is refused in a question, an option name or its description.
- A shorter quote is refused when at least two of its words have four letters or more, and the spec
  does not use the same words outside its choice list.
- A spec line that an option writes may keep a quote the old line already had. It may not add one.
  In `spec choices ask`, an option may also give back a line that was searched before and is now gone, letter
  for letter, even when it holds a quote. The decision file then holds those words.

The question is then written again in other words. In the AI sign-off and the receipt file, a listed
choice that repeats such a quote shows `[request words]` in its place. There a short quote is hidden
also when the spec uses it elsewhere. The quote with the most words is hidden first, so a short quote inside
it leaves no part of it visible. In the context of a question, each spec line and the option name of a replaced decision
hide the quotes of all listed choices the same way. A removed choice line the question covers counts too.

The reason in a `No choices:` line can repeat the request too. Shared files show
`No choices. The reason is in the local record.` in its place. The report still shows the reason.

### Overruled answers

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
