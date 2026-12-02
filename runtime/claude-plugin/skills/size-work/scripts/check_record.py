#!/usr/bin/env python3
"""Report whether the current step's required blocks are present and not stale (8.5 Record).

Reads the discovery record and checks that the current step's required blocks exist, hold
content and are not marked stale. A present-but-stale block counts as not satisfied, exactly
as the go-back map intends, so a resumed run can tell what still has to be redone (AC-15).

Standard library only. No network. Read-only: it writes nothing.

CLI:
  check_record.py --path <record.json> [--step <n>]   (step defaults to run.step)

stdout: {"ok", "issues"}. Exit 0 when clean, 1 when a required block is missing or stale.

Run with --help to print the usage.
"""

import argparse
import sys
from pathlib import Path
from urllib.parse import parse_qsl, urlsplit

import canonical
import record

# The required-blocks map, the mode-specific required map and the present() test are the single
# canonical definitions in record.py (RULE-11). This reader imports them rather than keeping its
# own copies, so the two files can never drift. record.py is safe to import: its CLI is guarded by
# __main__. Which map governs a given record is decided by record.required_for, keyed off run.mode:
# REQUIRED in build mode and MODE_REQUIRED in the existing-work modes.
REQUIRED = record.REQUIRED
MODE_REQUIRED = record.MODE_REQUIRED
present = record.present

SCAN_KEYS = {"lines_read", "jira_prefixes", "github_refs"}
PREFIX_KEYS = {"prefix", "count"}
SCAN_PATH = "setup -> ticket_key_scan"
SCAN_MESSAGE = (
    "The ticket key scan holds counts only: lines_read, each prefix with its count, and "
    "github_refs, never examples, branch names or commit text."
)
LINK_KINDS = {"jira", "confluence", "sharepoint", "google-drive", "github"}
# The query parameters that only name a place; systems.py keeps these and drops every other one.
LOCATION_PARAMS = ("id", "RootFolder", "pageId", "spaceKey")
LINKS_PATH = "setup -> system_links"
LINKS_MESSAGE = (
    "system_links holds each link kind (jira, confluence, sharepoint, google-drive or github) "
    "with a list of https links only, with no user name, password or fragment, and no query "
    "parameter but a location one (id, RootFolder, pageId or spaceKey)."
)
KEYS_PATH = "setup -> project_keys"
KEYS_MESSAGE = "project_keys is a list of Jira project keys."


def is_count(value):
    return isinstance(value, int) and not isinstance(value, bool) and value >= 0


def prefix_ok(entry):
    return (
        isinstance(entry, dict)
        and set(entry) == PREFIX_KEYS
        and isinstance(entry["prefix"], str)
        and is_count(entry["count"])
    )


def comparison_issues(rec):
    today = rec.get("today")
    if not isinstance(today, list):
        return []
    issues = []
    for index, entry in enumerate(today):
        if not isinstance(entry, dict) or "comparison" not in entry:
            continue
        if entry["comparison"] not in record.COMPARISON_VALUES:
            issues.append(canonical.issue(
                "COMPARISON",
                "today[{0}] -> comparison".format(index),
                "comparison must be one of {0}.".format(", ".join(record.COMPARISON_VALUES)),
            ))
    return issues


def scan_issues(rec):
    setup = rec.get("setup")
    scan = setup.get("ticket_key_scan") if isinstance(setup, dict) else None
    if scan is None:
        return []
    valid = (
        isinstance(scan, dict)
        and set(scan) == SCAN_KEYS
        and is_count(scan["lines_read"])
        and is_count(scan["github_refs"])
        and isinstance(scan["jira_prefixes"], list)
        and all(prefix_ok(entry) for entry in scan["jira_prefixes"])
    )
    return [] if valid else [canonical.issue("SCAN", SCAN_PATH, SCAN_MESSAGE)]


def clean_url(value):
    if not isinstance(value, str):
        return False
    parts = urlsplit(value)
    query = parse_qsl(parts.query, keep_blank_values=True)
    return (
        parts.scheme == "https"
        and bool(parts.hostname)
        and parts.username is None
        and parts.password is None
        and all(name in LOCATION_PARAMS for name, _ in query)
        and (bool(query) or "?" not in value)
        and not parts.fragment
        and "#" not in value
    )


def system_issues(rec):
    """Refuse system_links that hold anything but clean links under a known kind; old records pass."""
    setup = rec.get("setup")
    if not isinstance(setup, dict):
        return []
    issues = []
    links = setup.get("system_links")
    if links is not None:
        valid = isinstance(links, dict) and all(
            kind in LINK_KINDS and isinstance(urls, list) and all(clean_url(url) for url in urls)
            for kind, urls in links.items()
        )
        if not valid:
            issues.append(canonical.issue("SYSTEM", LINKS_PATH, LINKS_MESSAGE))
    keys = setup.get("project_keys")
    if keys is not None and not (
        isinstance(keys, list) and all(isinstance(key, str) and key for key in keys)
    ):
        issues.append(canonical.issue("SYSTEM", KEYS_PATH, KEYS_MESSAGE))
    return issues


def check(rec, step=None):
    """Return the list of issues for the given step (run.step by default)."""
    issues = []
    run = rec.get("run")
    if not isinstance(run, dict):
        return [canonical.issue("RECORD", "run", "Record is missing its run block.")]
    mode = run.get("mode", "build")
    if step is None:
        step = run.get("step")
    # Build mode keeps its exact step-keyed behaviour, including the unknown-step guard (INV-1).
    if mode == "build" and step not in REQUIRED:
        return [canonical.issue("STEP", "step", "Unknown step {0}.".format(step))]
    stale = set(rec.get("stale", []))
    for block in record.required_for(rec, step):
        path = "step {0} -> {1}".format(step, block)
        if not present(rec.get(block)):
            issues.append(canonical.issue("MISSING", path, "Required block is missing or empty."))
        elif block in stale:
            issues.append(canonical.issue("STALE", path, "Required block is stale and must be redone."))
    return issues + scan_issues(rec) + comparison_issues(rec) + system_issues(rec)


def main(argv=None):
    parser = argparse.ArgumentParser(description="Check the record for the current step.")
    parser.add_argument("--path", required=True, type=Path)
    parser.add_argument("--step", type=int)
    args = parser.parse_args(argv)
    rec = canonical.load(args.path)
    issues = check(rec, step=args.step)
    return canonical.result(issues)


if __name__ == "__main__":
    sys.exit(main())
