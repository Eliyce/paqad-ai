# Connecting the tracker

verified: 2026-12-02

Confirm whether the tracker can be read and whether it can be written to, as two separate checks,
and read the project's setup, by capability (PLG-7). Resolve
each action from what the connector exposes; do not hard-code a tool name. This skill handles no
credentials and no connector authorization: those stay with the user or their admin.

## Choose the Jira project from the repository

Skip this when the system's Jira links already set `setup.project_key` and `setup.project_keys`
(`setup.project_key_source` `system`): ask no project question.

Before any tracker read, read up to 100 branch names and the last 50 commit subjects on the default
branch through the repository connector's list actions, and count the ticket key prefixes (keys
like ABC-123, in any case; never UTF, ISO, SHA, HTTP, HTTPS, RFC, CVE or V). A prefix with at least
3 hits and at least twice the next one is clear: check that project with one read and recommend it
in one choice prompt. At least 3 hits but less than twice the next: one choice prompt, most hits
first. Fewer than 3 hits, nothing read or no repository: ask which project to use. Only `#123`
refs: the tracker is GitHub. Every prompt offers a different project. Never search the tracker
broadly to find the project.

If the checks cannot run, do the same by hand: count the prefixes in the branch names and commit
subjects you can see, apply the same thresholds, and ask when none reaches 3 hits.

Either way, record only the counts in `setup.ticket_key_scan` (`lines_read`, each prefix with its
count, `github_refs`). Drop the script's `examples` list before recording; the record check
refuses a scan that holds example keys, branch names or commit text.

## Check read access for grounding

Run one read-only search in the target project. If it answers, the tracker is readable: store
`setup.tracker_readable` as true and add the tracker to `setup.grounding_sources`. If the read is
refused or the connector is off, store false and try no other route. With a system, run the one read-only search in each listed
project; a project that refuses or times out is tried once more, then skipped and named once in
the sources line, and the rest are still read. Posting still goes to `setup.project_key`. Never create, edit or delete
an issue to test access. A tracker that answers the read but refuses the write still grounds the
idea; say once, before grounding starts, that the tickets will leave by export.

## Confirm write access (PUB-7)

Check that the connector offers a create-issue action for the target project and that the user can
create issues there. If any of these is true, say which in plain words, name who usually fixes it,
and offer the export fallback (PUB-8). Stop before drafting is wasted only when the tracker cannot
be read as well:

- the connector is not switched on
- the connector exposes read tools but no write tools
- the user has no permission to create issues in that project

Do not assert a specific admin scope. The export fallback is always available: the approved set can
be downloaded as a tracker-importer file, which needs the project's create and bulk-change
permissions to import.

## Read the project setup (PUB-1)

Read these through the connector and store them in the `setup` block:

- issue types for the project, and which is the epic type and which is the story type
- required fields per issue type
- link types (the actions that list them differ by connector version)
- the size field id (story points or similar) and the sprint field id: these are custom fields
  whose ids differ per site, found from the issue type's full field list

## Actions, not tool names (PUB-1)

Tracker profiles name actions; the right tool for each action is found at runtime from the
connector. For example, link creation is exposed under different names in different connector
versions, so pick whichever the connector offers. The Jira action names are in
`tracker-profiles-jira.md`.

## Warn about run labels once (PUB-4)

Every created issue will carry the shared discovery label and a run label (the run id in lowercase).
Run labels accumulate in the site's label list over time. Tell the user this once, here at step 0.
