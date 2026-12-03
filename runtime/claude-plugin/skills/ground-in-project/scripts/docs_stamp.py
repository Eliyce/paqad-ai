#!/usr/bin/env python3
"""Render and find the copy line that starts every page copied from docs/modules.

Every copied page starts with one line, filled in:

  Copied from the {repo} repository, {path}, on {date} at version {short commit}. Edit the docs
  in the repository, not here.

The same script writes the line (copy-docs) and finds it again (discovery), so the write side and
the read side cannot drift. Parsing takes the first non-empty line of a page and tolerates
surrounding whitespace, Markdown quote marks and emphasis, which a doc store may add.

Standard library only (Python 3.9+). No network. Writes nothing. render runs git only when
--commit is not given.

CLI:
  docs_stamp.py render --repo NAME --path PATH [--date YYYY-MM-DD] [--commit SHORT] [--root DIR]
  docs_stamp.py parse  [--file F]                 (stdin when no file)
  docs_stamp.py age    --date YYYY-MM-DD [--today YYYY-MM-DD]
  docs_stamp.py scan   --pages F [--today YYYY-MM-DD]

scan reads a JSON list of pages, each {"title", "url", "first_line"}, and returns the pages that
carry the copy line, the newest copy date and the sources-line age note.

stdout: render prints the line; the other commands print one JSON object. Exit 0 on success, 2
on bad flags or input.

Run with --help to print the usage.
"""

import argparse
import datetime
import json
import re
import subprocess
import sys

TEMPLATE = (
    "Copied from the {repo} repository, {path}, on {date} at version {commit}. "
    "Edit the docs in the repository, not here."
)
STAMP = re.compile(
    r"^Copied from the (?P<repo>.+?) repository, (?P<path>.+?), on (?P<date>\d{4}-\d{2}-\d{2}) "
    r"at version (?P<commit>[0-9A-Za-z]+)\. Edit the docs in the repository, not here\.$"
)
DECORATION = re.compile(r"^[\s>*_]+|[\s*_]+$")
STALE_AFTER_DAYS = 30
AGE_NOTE = "(copied {days} days ago)"


class UsageError(Exception):
    """Raised for bad flags or input; the CLI exits 2."""


def parse_date(text):
    try:
        return datetime.datetime.strptime(text, "%Y-%m-%d").date()
    except (TypeError, ValueError):
        raise UsageError("dates are YYYY-MM-DD, got {0!r}".format(text))


def render(repo, path, date, commit):
    return TEMPLATE.format(repo=repo, path=path, date=date, commit=commit)


def short_commit(root):
    result = subprocess.run(
        ["git", "-C", root, "rev-parse", "--short", "HEAD"],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        universal_newlines=True,
        check=False,
    )
    commit = result.stdout.strip()
    if result.returncode != 0 or not commit:
        raise UsageError("no git commit found in {0}; pass --commit".format(root))
    return commit


def first_line(text):
    for line in (text or "").splitlines():
        if line.strip():
            return line
    return ""


def parse(text):
    """Return the stamp fields from the first non-empty line, or None when it carries none."""
    line = DECORATION.sub("", first_line(text))
    found = STAMP.match(line)
    if not found:
        return None
    return {key: found.group(key) for key in ("repo", "path", "date", "commit")}


def age(date, today):
    days = (parse_date(today) - parse_date(date)).days
    stale = days > STALE_AFTER_DAYS
    return {"days": days, "stale": stale, "note": AGE_NOTE.format(days=days) if stale else ""}


def scan(pages, today):
    """Return the stamped pages, the newest copy date and its age note."""
    if not isinstance(pages, list):
        raise UsageError("--pages must hold a JSON list of pages")
    stamped = []
    for page in pages:
        if not isinstance(page, dict):
            continue
        stamp = parse(page.get("first_line", ""))
        if stamp:
            stamped.append({"title": page.get("title", ""), "url": page.get("url", ""),
                            "stamp": stamp})
    newest = max((page["stamp"]["date"] for page in stamped), default=None)
    out = {"stamped": stamped, "count": len(stamped), "newest_date": newest}
    if newest:
        out["age"] = age(newest, today)
    return out


def today_text():
    return datetime.date.today().isoformat()


def build_parser():
    parser = argparse.ArgumentParser(
        description="Render or find the copy line at the top of a page copied from docs/modules."
    )
    commands = parser.add_subparsers(dest="command")
    sub = commands.add_parser("render")
    sub.add_argument("--repo", required=True)
    sub.add_argument("--path", required=True)
    sub.add_argument("--date")
    sub.add_argument("--commit")
    sub.add_argument("--root", default=".")
    sub = commands.add_parser("parse")
    sub.add_argument("--file")
    sub = commands.add_parser("age")
    sub.add_argument("--date", required=True)
    sub.add_argument("--today")
    sub = commands.add_parser("scan")
    sub.add_argument("--pages", required=True)
    sub.add_argument("--today")
    return parser


def run(args, stdin):
    if args.command == "render":
        date = args.date or today_text()
        parse_date(date)
        commit = args.commit or short_commit(args.root)
        return render(args.repo, args.path, date, commit) + "\n"
    if args.command == "parse":
        if args.file:
            with open(args.file, "r", encoding="utf-8") as handle:
                text = handle.read()
        else:
            text = stdin.read()
        stamp = parse(text)
        return json.dumps({"found": stamp is not None, "stamp": stamp}, sort_keys=True) + "\n"
    if args.command == "age":
        return json.dumps(age(args.date, args.today or today_text()), sort_keys=True) + "\n"
    with open(args.pages, "r", encoding="utf-8") as handle:
        try:
            pages = json.load(handle)
        except ValueError:
            raise UsageError("--pages is not valid JSON")
    out = scan(pages, args.today or today_text())
    return json.dumps(out, sort_keys=True, ensure_ascii=False) + "\n"


def main(argv=None, stdin=None):
    parser = build_parser()
    args = parser.parse_args(argv)
    if args.command is None:
        parser.print_usage(sys.stderr)
        return 2
    try:
        sys.stdout.write(run(args, stdin or sys.stdin))
    except UsageError as error:
        sys.stderr.write("usage error: {0}\n".format(error))
        return 2
    except OSError as error:
        sys.stderr.write("cannot read input: {0}\n".format(error))
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
