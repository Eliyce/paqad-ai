#!/usr/bin/env python3
"""Plan, pack and check a copy of docs/modules to a doc store (copy-docs, C3 to C7).

plan walks docs/modules into one parent page per module, titled by the module folder, and one
child page per Markdown doc under it, titled "<module>: <first heading>" so titles stay unique in a
space. When two docs in one module share a first heading, each of them gets its path inside the
module added, "<module>: <first heading> (<path>)", so every title in the plan is unique. Every page body starts with the copy line from docs_stamp.py. Given the pages already in the
chosen space or folder, each page is marked:

  new        no page carries this page's copy line and no page has its title
  update     a page carries the copy line for the same repository and path
  edited     as update, but the page changed in the store on a day after its copy date; it is
             replaced. A change on the copy day itself cannot be told apart from the copy, so
             such a page is an update with the note "changed on its copy day"
  blocked    a page with the same title has no matching copy line; it is skipped, never
             overwritten and never duplicated. A new child page whose module page is blocked
             is blocked too, so it is never created at the top of the space

Pages are matched by the copy line only, never by a search index or fuzzy text. Nothing is ever
deleted, moved or re-shared.

zip writes the same pages as Markdown files in one zip that mirrors docs/modules, for upload by
hand when no connector can write. Entry names come only from paths under docs/modules; symlinks
are never followed, and a doc whose name holds a backslash, a colon or a path step outside
docs/modules is left out and named.

readback compares the first line read back from each written page with the copy line it should
carry and reports created, updated, blocked or failed, with links.

Standard library only (Python 3.9+). No network. plan and readback write nothing; zip writes only
the file named by --out.

CLI:
  plan_copy.py plan --root DIR --repo NAME --date YYYY-MM-DD --commit SHORT
                    [--existing pages.json] [--target NAME] [--no-body]
  plan_copy.py zip  --root DIR --repo NAME --date YYYY-MM-DD --commit SHORT --out FILE.zip
  plan_copy.py readback --plan plan.json --read pages.json

The existing and read-back files are JSON lists of pages: {"id", "title", "url", "first_line",
"last_modified"} (last_modified is optional; without it edits cannot be checked) and, for
readback, an optional "path" and "error".

stdout: one JSON object. Exit 0 on success, 1 when readback finds a failed page, 2 on bad flags or
input.

Run with --help to print the usage.
"""

import argparse
import datetime
import json
import os
import re
import sys
import zipfile

import check_readback
import docs_stamp

MODULES_DIR = ("docs", "modules")
HEADING = re.compile(r"^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$")
ZIP_TIME = (1980, 1, 1, 0, 0, 0)
ACTION_WORDS = {
    "new": "new",
    "update": "update",
    "edited": "edited in the store (will be replaced)",
    "blocked": "blocked: a page with this title has no copy line",
}
NO_CHANGE_TIME = "edits cannot be checked"
SAME_DAY = "changed on its copy day, so edits made that day cannot be checked"
PARENT_BLOCKED = "blocked: its module page is blocked"
ZIP_LINE = (
    "No connector here can write pages, so I built the pages as Markdown files in one zip for you "
    "to upload. Keep the first line of each page: it lets a later copy or discovery find them."
)


class UsageError(Exception):
    """Raised for bad flags or input; the CLI exits 2."""


# --------------------------------------------------------------------------- the tree


def modules_root(root):
    path = os.path.join(root, *MODULES_DIR)
    if not os.path.isdir(path) or os.path.islink(path):
        raise UsageError("no docs/modules folder under {0}".format(root))
    return path


def doc_files(module_dir):
    """Yield (relative posix path, absolute path) for every Markdown doc, never via a symlink."""
    for dirpath, dirnames, filenames in os.walk(module_dir, followlinks=False):
        dirnames[:] = sorted(
            name for name in dirnames
            if not os.path.islink(os.path.join(dirpath, name)) and not name.startswith(".")
        )
        for name in sorted(filenames):
            full = os.path.join(dirpath, name)
            if not name.endswith(".md") or os.path.islink(full):
                continue
            rel = os.path.relpath(full, module_dir).replace(os.sep, "/")
            yield rel, full


def first_heading(text, fallback):
    for line in text.splitlines():
        found = HEADING.match(line)
        if found:
            return found.group(1)
    return fallback


def read_text(path):
    with open(path, "r", encoding="utf-8") as handle:
        return handle.read()


def unique_titles(children):
    """Add the doc's path inside its module to every title that two docs of a module share."""
    groups = {}
    for child in children:
        groups.setdefault(check_readback.norm_title(child["title"]), []).append(child)
    for clash in groups.values():
        if len(clash) > 1:
            for child in clash:
                child["title"] = "{0} ({1})".format(child["title"], child["rel"])
    for child in children:
        child.pop("rel")


def build_pages(root, repo, date, commit):
    """Return the pages in order: each module's parent page, then its child pages."""
    base = modules_root(root)
    pages = []
    for module in sorted(os.listdir(base)):
        module_dir = os.path.join(base, module)
        if module.startswith(".") or os.path.islink(module_dir) or not os.path.isdir(module_dir):
            continue
        parent_path = "docs/modules/{0}".format(module)
        children = []
        for rel, full in doc_files(module_dir):
            text = read_text(full)
            path = "{0}/{1}".format(parent_path, rel)
            title = "{0}: {1}".format(module, first_heading(text, rel[:-3]))
            children.append({"module": module, "title": title, "path": path, "rel": rel,
                             "parent_path": parent_path, "source": text})
        if not children:
            continue
        unique_titles(children)
        listing = "\n".join("- {0}".format(child["title"]) for child in children)
        pages.append({"module": module, "title": module, "path": parent_path,
                      "parent_path": None, "source": "# {0}\n\n{1}\n".format(module, listing)})
        pages.extend(children)
    for page in pages:
        stamp = docs_stamp.render(repo, page["path"], date, commit)
        page["stamp"] = stamp
        page["body"] = "{0}\n\n{1}".format(stamp, page.pop("source"))
    return pages


# --------------------------------------------------------------------------- the plan


def store_day(last_modified):
    """Return the UTC day a store last changed a page, or None when the value cannot be read.

    ISO-8601 dates and times (with Z or an offset; a time with no zone is taken as written) and
    epoch seconds or milliseconds are read; anything else cannot be checked.
    """
    if isinstance(last_modified, bool):
        return None
    if isinstance(last_modified, (int, float)):
        seconds = last_modified / 1000.0 if last_modified > 1e11 else float(last_modified)
        try:
            return datetime.datetime.fromtimestamp(seconds, datetime.timezone.utc).date()
        except (OverflowError, OSError, ValueError):
            return None
    if not isinstance(last_modified, str) or not last_modified.strip():
        return None
    text = last_modified.strip()
    if text.endswith(("Z", "z")):
        text = text[:-1] + "+00:00"
    try:
        when = datetime.datetime.fromisoformat(text)
    except ValueError:
        try:
            return datetime.date.fromisoformat(text)
        except ValueError:
            return None
    if when.tzinfo is not None:
        when = when.astimezone(datetime.timezone.utc)
    return when.date()


def change_state(last_modified, date):
    """Return edited, same-day, unchanged or unknown for a stamped page and its copy date.

    The copy line carries only the copy day, and writing the copy itself changes the page that
    day, so only a change on a later day is surely an edit. A change on the copy day is reported
    as one that cannot be checked rather than passed over silently. A store time in UTC can land
    a day after a late local copy; that flags a fresh copy as edited, the safe side.
    """
    day = store_day(last_modified)
    if day is None:
        return "unknown"
    copied = docs_stamp.parse_date(date)
    if day > copied:
        return "edited"
    if day == copied:
        return "same-day"
    return "unchanged"


def mark(pages, existing, repo):
    by_path = {}
    by_title = {}
    for page in existing:
        if not isinstance(page, dict):
            continue
        stamp = docs_stamp.parse(page.get("first_line", ""))
        if stamp and stamp["repo"] == repo:
            by_path.setdefault(stamp["path"], (page, stamp))
        by_title.setdefault(check_readback.norm_title(page.get("title")), []).append(page)
    for page in pages:
        found = by_path.get(page["path"])
        if found:
            store_page, stamp = found
            page["page_id"] = store_page.get("id")
            page["url"] = store_page.get("url", "")
            state = change_state(store_page.get("last_modified"), stamp["date"])
            if state == "unknown":
                page["note"] = NO_CHANGE_TIME
            elif state == "same-day":
                page["note"] = SAME_DAY
            page["action"] = "edited" if state == "edited" else "update"
        elif by_title.get(check_readback.norm_title(page["title"])):
            same = by_title[check_readback.norm_title(page["title"])][0]
            page["action"] = "blocked"
            page["url"] = same.get("url", "")
        else:
            page["action"] = "new"
    blocked_parents = {page["path"] for page in pages
                       if page["parent_path"] is None and page["action"] == "blocked"}
    for page in pages:
        if page["parent_path"] in blocked_parents and page["action"] == "new":
            page["action"] = "blocked"
            page["reason"] = PARENT_BLOCKED
    return pages


def table(pages, target):
    rows = ["Target: {0}".format(target or "not chosen yet"), "",
            "| Module | Page title | Action |", "|---|---|---|"]
    for page in pages:
        action = page.get("reason") or ACTION_WORDS[page["action"]]
        if page.get("note"):
            action = "{0}, {1}".format(action, page["note"])
        rows.append("| {0} | {1} | {2} |".format(page["module"], page["title"], action))
    return "\n".join(rows)


def plan(root, repo, date, commit, existing=None, target=None, with_body=True):
    docs_stamp.parse_date(date)
    pages = mark(build_pages(root, repo, date, commit), existing or [], repo)
    counts = {action: 0 for action in ACTION_WORDS}
    for page in pages:
        counts[page["action"]] += 1
        if not with_body:
            page.pop("body")
    return {"target": target, "repo": repo, "date": date, "commit": commit, "pages": pages,
            "counts": counts, "table": table(pages, target)}


# --------------------------------------------------------------------------- the zip


def safe_name(path):
    """Return the zip entry name for a docs/modules path; refuse any name that could escape it."""
    if not isinstance(path, str) or not path.startswith("docs/modules/"):
        raise UsageError("unsafe zip entry {0!r}".format(path))
    name = path[len("docs/modules/"):]
    parts = name.split("/")
    if (
        "\\" in name
        or ":" in name
        or "\x00" in name
        or any(part in ("", ".", "..") for part in parts)
    ):
        raise UsageError("unsafe zip entry {0!r}".format(path))
    return name


def write_zip(root, repo, date, commit, out):
    docs_stamp.parse_date(date)
    pages = build_pages(root, repo, date, commit)
    names = []
    left_out = []
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as archive:
        for page in pages:
            try:
                name = safe_name(page["path"])
            except UsageError:
                left_out.append(page["path"])
                continue
            if page["parent_path"] is None:
                name = "{0}.md".format(name)
            info = zipfile.ZipInfo(name, date_time=ZIP_TIME)
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o644 << 16
            archive.writestr(info, page["body"])
            names.append(name)
    return {"zip": out, "entries": names, "left_out": left_out, "line": ZIP_LINE}


# --------------------------------------------------------------------------- read back


def readback(planned, read_pages):
    by_path = {}
    for page in read_pages:
        if not isinstance(page, dict):
            continue
        stamp = docs_stamp.parse(page.get("first_line", ""))
        path = page.get("path") or (stamp or {}).get("path")
        if path:
            by_path[path] = (page, stamp)
    rows = []
    for page in planned.get("pages", []):
        if page["action"] == "blocked":
            rows.append({"title": page["title"], "result": "blocked", "url": page.get("url", "")})
            continue
        found = by_path.get(page["path"])
        expected = docs_stamp.parse(page["stamp"])
        ok = bool(found) and not found[0].get("error") and found[1] == expected
        if not ok:
            result = "failed"
        else:
            result = "created" if page["action"] == "new" else "updated"
        url = (found[0].get("url") if found else None) or page.get("url", "")
        rows.append({"title": page["title"], "result": result, "url": url})
    counts = {name: sum(1 for row in rows if row["result"] == name)
              for name in ("created", "updated", "blocked", "failed")}
    lines = ["| Page | Result | Link |", "|---|---|---|"]
    lines += ["| {0} | {1} | {2} |".format(row["title"], row["result"], row["url"] or "none")
              for row in rows]
    return {"ok": counts["failed"] == 0, "rows": rows, "counts": counts, "table": "\n".join(lines)}


# --------------------------------------------------------------------------- CLI


def load_json(path, what):
    try:
        with open(path, "r", encoding="utf-8") as handle:
            return json.load(handle)
    except ValueError:
        raise UsageError("{0} is not valid JSON".format(what))


def build_parser():
    parser = argparse.ArgumentParser(
        description="Plan, zip or read back a copy of docs/modules to a doc store."
    )
    commands = parser.add_subparsers(dest="command")
    for name in ("plan", "zip"):
        sub = commands.add_parser(name)
        sub.add_argument("--root", required=True)
        sub.add_argument("--repo", required=True)
        sub.add_argument("--date", required=True)
        sub.add_argument("--commit", required=True)
        if name == "plan":
            sub.add_argument("--existing")
            sub.add_argument("--target")
            sub.add_argument("--no-body", action="store_true")
        else:
            sub.add_argument("--out", required=True)
    sub = commands.add_parser("readback")
    sub.add_argument("--plan", required=True)
    sub.add_argument("--read", required=True)
    return parser


def run(args):
    if args.command == "plan":
        existing = load_json(args.existing, "--existing") if args.existing else []
        if not isinstance(existing, list):
            raise UsageError("--existing must hold a JSON list of pages")
        return plan(args.root, args.repo, args.date, args.commit, existing, args.target,
                    not args.no_body), 0
    if args.command == "zip":
        return write_zip(args.root, args.repo, args.date, args.commit, args.out), 0
    planned = load_json(args.plan, "--plan")
    read_pages = load_json(args.read, "--read")
    if not isinstance(planned, dict) or not isinstance(read_pages, list):
        raise UsageError("--plan holds the plan object and --read a list of pages")
    out = readback(planned, read_pages)
    return out, 0 if out["ok"] else 1


def main(argv=None):
    parser = build_parser()
    args = parser.parse_args(argv)
    if args.command is None:
        parser.print_usage(sys.stderr)
        return 2
    try:
        out, code = run(args)
    except (UsageError, docs_stamp.UsageError) as error:
        sys.stderr.write("usage error: {0}\n".format(error))
        return 2
    except OSError as error:
        sys.stderr.write("cannot read input: {0}\n".format(error))
        return 2
    sys.stdout.write(json.dumps(out, sort_keys=True, ensure_ascii=False) + "\n")
    return code


if __name__ == "__main__":
    sys.exit(main())
