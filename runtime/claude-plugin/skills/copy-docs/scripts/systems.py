#!/usr/bin/env python3
"""Read the Systems list, sort each link by kind and match the system for a run.

The Systems value is one JSON object: each system name maps to a list of links. A link is an
https URL string, or an object {"url", "type"} with type one of jira, confluence, sharepoint,
google-drive or github. The value comes from two places, read in this order:

1. the plugin setting text, as the skill text shows it;
2. the block in the Project instructions that starts with "paqad systems:".

An empty setting, or the setting placeholder left as it was written (never filled in by the
host), counts as not set: the Project block is used and the bad-JSON sentence is never said.
JSON that cannot be read makes the bad-JSON sentence be said once, and the run carries on as if
that source were not set. When both are set, the setting's systems come first and the Project
systems not in the setting are added.

paqad never writes or stores the list. The add command only prints the full updated JSON for the
person to paste back where they keep it.

Standard library only (Python 3.9+). No network. Reads the given files or stdin; writes nothing.

CLI:
  systems.py load  [--setting-file F] [--project-file F]
  systems.py match [--setting-file F] [--project-file F] [--repository URL] [--jira-project KEY]
                   [--connected KIND ...]
  systems.py add   [--setting-file F] [--project-file F] --name NAME --link URL [--link URL ...]
                   [--connected KIND ...]
  systems.py classify --url URL [--type TYPE]

A file given as "-" is read from stdin. stdout is one JSON object. Exit 0 on success, 2 on bad
flags.

Run with --help to print the usage.
"""

import argparse
import json
import re
import sys
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

TYPES = ("jira", "confluence", "sharepoint", "google-drive", "github")
KIND_NAMES = {
    "jira": "Jira",
    "confluence": "Confluence",
    "sharepoint": "SharePoint",
    "google-drive": "Google Drive",
    "github": "GitHub",
}
DOC_KINDS = ("confluence", "sharepoint", "google-drive")
PLACEHOLDER = re.compile(r"^\$\{user_config\.[A-Za-z0-9_]+\}$")
PROJECT_MARKER = "paqad systems:"
KEY = r"([A-Za-z][A-Za-z0-9_]{1,9})"
JIRA_PATHS = (
    re.compile(r"/jira/software/c/projects/" + KEY + r"(?:/|$)"),
    re.compile(r"/jira/software/projects/" + KEY + r"(?:/|$)"),
    re.compile(r"/jira/servicedesk/projects/" + KEY + r"(?:/|$)"),
    re.compile(r"/jira/core/projects/" + KEY + r"(?:/|$)"),
    re.compile(r"/projects/" + KEY + r"(?:/|$)"),
    re.compile(r"/browse/" + KEY + r"-\d+(?:/|$)"),
    re.compile(r"/browse/" + KEY + r"(?:/|$)"),
)
# Query parameters that name a place (a SharePoint library folder, a Confluence page or space, a
# Drive file) and carry no secret. Every other parameter (sharing keys, tokens) is dropped.
LOCATION_PARAMS = ("id", "RootFolder", "pageId", "spaceKey")
GIT_SSH = re.compile(r"^(?:ssh://)?git@([^:/]+)[:/](.+)$")

BAD_JSON_SENTENCE = (
    "Your systems list isn't valid JSON, so I'm ignoring it for now. Paste it again in Settings "
    "and I'll use it next time."
)
HAND_BACK_SENTENCE = (
    "Here's your updated systems list. Paste it into Settings (or your Project instructions) so "
    "I don't ask again."
)
NO_CONNECTOR_SENTENCE = (
    "I can't read the {kind} links for {system} because no {kind} connector is switched on. "
    "Switch it on and I'll include them."
)


class UsageError(Exception):
    """Raised for a bad command line; the CLI exits 2."""


# --------------------------------------------------------------------------- reading


def is_not_set(text):
    """True for an empty value or the setting placeholder that the host never filled in."""
    stripped = (text or "").strip()
    return not stripped or bool(PLACEHOLDER.match(stripped))


def project_block(text):
    """Return the JSON text after the 'paqad systems:' marker, or None when there is no block."""
    text = text or ""
    at = text.lower().find(PROJECT_MARKER)
    if at < 0:
        return None
    rest = text[at + len(PROJECT_MARKER):]
    start = rest.find("{")
    if start < 0:
        return ""
    return rest[start:]


def parse_value(text):
    """Return (systems or None, state). state is set, not-set or invalid."""
    if is_not_set(text):
        return None, "not-set"
    try:
        value, _ = json.JSONDecoder().raw_decode(text.strip())
    except ValueError:
        return None, "invalid"
    if not isinstance(value, dict):
        return None, "invalid"
    return value, "set"


def parse_project(text):
    block = project_block(text)
    if block is None:
        return None, "not-set"
    if not block.strip():
        return None, "invalid"
    return parse_value(block)


# --------------------------------------------------------------------------- links


def jira_key(path):
    for pattern in JIRA_PATHS:
        found = pattern.search(path)
        if found:
            return found.group(1).upper()
    return None


def kind_from_url(parts):
    host = (parts.hostname or "").lower()
    path = parts.path.lower()
    if host == "atlassian.net" or host.endswith(".atlassian.net"):
        if path.startswith("/wiki"):
            return "confluence"
        if path.startswith("/browse") or path.startswith("/jira"):
            return "jira"
        return None
    if host == "sharepoint.com" or host.endswith(".sharepoint.com"):
        return "sharepoint"
    if host in ("drive.google.com", "docs.google.com"):
        return "google-drive"
    if host in ("github.com", "www.github.com"):
        return "github"
    return None


def strip_url(url):
    """Drop the fragment and every query parameter but the location ones, so no sharing key or
    token is ever kept while a folder or page named in the query still points at that place."""
    parts = urlsplit(url)
    kept = [(name, value) for name, value in parse_qsl(parts.query, keep_blank_values=False)
            if name in LOCATION_PARAMS]
    return urlunsplit((parts.scheme, parts.netloc, parts.path, urlencode(kept), ""))


def redact(text):
    """Name a link by scheme, host and path only: never a user name, password, query or fragment."""
    text = text.strip()
    try:
        parts = urlsplit(text)
        host = parts.hostname or ""
        port = parts.port
    except ValueError:
        return "an unreadable link"
    if port:
        host = "{0}:{1}".format(host, port)
    if "@" in parts.path or (not host and "@" in text):
        return "a link that carries a user name or password"
    return urlunsplit((parts.scheme, host, parts.path, "", ""))


def classify(entry):
    """Return (link, reason). link is {"url", "kind"} (+ "project_key" for Jira); reason names a skip."""
    if isinstance(entry, str):
        url, given = entry, None
    elif isinstance(entry, dict) and isinstance(entry.get("url"), str):
        url, given = entry["url"], entry.get("type")
        if given not in TYPES:
            return None, "unknown type"
    else:
        return None, "not a link"
    url = url.strip()
    parts = urlsplit(url)
    if parts.scheme.lower() != "https" or not parts.hostname:
        return None, "not an https link"
    if parts.username is not None or parts.password is not None:
        return None, "carries a user name or password"
    kind = given or kind_from_url(parts)
    if kind is None:
        return None, "unknown kind"
    link = {"url": strip_url(url), "kind": kind}
    if kind == "jira":
        key = jira_key(parts.path)
        if key is None:
            return None, "no Jira project in the link"
        link["project_key"] = key
    return link, None


def describe(entry):
    """Name a skipped entry for the person without any credential, query or fragment it holds."""
    if isinstance(entry, str):
        return redact(entry)
    if isinstance(entry, dict):
        shown = {}
        if isinstance(entry.get("url"), str):
            shown["url"] = redact(entry["url"])
        if isinstance(entry.get("type"), str):
            shown["type"] = entry["type"]
        return json.dumps(shown, sort_keys=True, ensure_ascii=False)
    if isinstance(entry, list):
        return "a list"
    return json.dumps(entry, ensure_ascii=False)


def sort_links(systems):
    """Return (links by system, skipped). Each skipped entry is named once."""
    sorted_systems = {}
    skipped = []
    seen = set()
    for name, entries in systems.items():
        if not isinstance(entries, list):
            skipped.append({"system": name, "entry": describe(entries), "reason": "not a list"})
            continue
        links = []
        for entry in entries:
            link, reason = classify(entry)
            if link is None:
                key = (name, describe(entry))
                if key not in seen:
                    seen.add(key)
                    skipped.append({"system": name, "entry": describe(entry), "reason": reason})
                continue
            if link not in links:
                links.append(link)
        sorted_systems[name] = links
    return sorted_systems, skipped


# --------------------------------------------------------------------------- loading


def read_source(path, stdin):
    if path is None:
        return ""
    if path == "-":
        return stdin.read()
    with open(path, "r", encoding="utf-8") as handle:
        return handle.read()


def load(setting_text, project_text):
    """Merge the two sources: the setting first, then Project systems not in the setting."""
    setting, setting_state = parse_value(setting_text)
    project, project_state = parse_project(project_text)
    raw = {}
    for source in (setting, project):
        for name, entries in (source or {}).items():
            if name not in raw:
                raw[name] = entries
    systems, skipped = sort_links(raw)
    sentences = []
    if "invalid" in (setting_state, project_state):
        sentences.append(BAD_JSON_SENTENCE)
    return {
        "sources": {"setting": setting_state, "project": project_state},
        "raw": raw,
        "systems": systems,
        "skipped": skipped,
        "sentences": sentences,
    }


# --------------------------------------------------------------------------- matching


def repo_id(url):
    """Normalise a repository link to host/owner/name: case, .git, a trailing slash, ssh form."""
    text = (url or "").strip()
    ssh = GIT_SSH.match(text)
    if ssh:
        host, path = ssh.group(1), ssh.group(2)
    else:
        parts = urlsplit(text)
        host, path = parts.hostname or "", parts.path
    segments = [segment for segment in path.split("/") if segment]
    if len(segments) < 2 or not host:
        return None
    name = segments[1]
    if name.lower().endswith(".git"):
        name = name[:-4]
    return "{0}/{1}/{2}".format(host.lower().replace("www.", "", 1), segments[0].lower(), name.lower())


def match(systems, repository=None, jira_project=None):
    """Return the system names matched by the repository link and by the Jira project."""
    wanted_repo = repo_id(repository) if repository else None
    wanted_key = (jira_project or "").strip().upper() or None
    by_repo, by_project = [], []
    for name, links in systems.items():
        for link in links:
            if wanted_repo and link["kind"] == "github" and repo_id(link["url"]) == wanted_repo:
                if name not in by_repo:
                    by_repo.append(name)
            if wanted_key and link.get("project_key") == wanted_key:
                if name not in by_project:
                    by_project.append(name)
    if by_repo and by_project:
        both = [name for name in by_repo if name in by_project]
        matched = both if both else by_repo + [n for n in by_project if n not in by_repo]
    else:
        matched = by_repo or by_project
    result = "none" if not matched else ("one" if len(matched) == 1 else "several")
    return {"result": result, "matched": matched, "by_repository": by_repo,
            "by_project": by_project}


def setup_for(name, links, connected=None):
    """Return the setup fields and the no-connector sentences for one system."""
    by_kind = {}
    for link in links:
        urls = by_kind.setdefault(link["kind"], [])
        if link["url"] not in urls:
            urls.append(link["url"])
    keys = []
    for link in links:
        key = link.get("project_key")
        if key and key not in keys:
            keys.append(key)
    setup = {"system": name, "system_links": {kind: by_kind[kind] for kind in sorted(by_kind)}}
    if keys:
        setup["project_key"] = keys[0]
        setup["project_keys"] = keys[1:]
        setup["project_key_source"] = "system"
    sentences = []
    if connected is not None:
        on = set(connected)
        for kind in sorted(by_kind):
            if kind not in on:
                sentences.append(NO_CONNECTOR_SENTENCE.format(kind=KIND_NAMES[kind], system=name))
    return setup, sentences


# --------------------------------------------------------------------------- hand back


def add(loaded, name, link_texts, connected=None):
    """Return the full updated JSON with the new system appended, and the setup for it."""
    name = (name or "").strip()
    if not name:
        raise UsageError("--name must not be empty")
    updated = dict(loaded["raw"])
    updated[name] = list(link_texts)
    links, skipped = sort_links({name: updated[name]})
    setup, sentences = setup_for(name, links[name], connected)
    text = json.dumps(updated, indent=2, ensure_ascii=False)
    return {
        "json": text,
        "hand_back": "{0}\n\n```json\n{1}\n```".format(HAND_BACK_SENTENCE, text),
        "setup": setup,
        "skipped": skipped,
        "sentences": sentences,
    }


# --------------------------------------------------------------------------- CLI


class Parser(argparse.ArgumentParser):
    def error(self, message):
        raise UsageError(message)


def build_parser():
    parser = Parser(
        description="Read the Systems list, sort links by kind, match the system and hand back "
        "the updated list. Prints one JSON object; writes nothing."
    )
    commands = parser.add_subparsers(dest="command")
    for name in ("load", "match", "add"):
        sub = commands.add_parser(name)
        sub.add_argument("--setting-file", help="the plugin setting text, or - for stdin")
        sub.add_argument("--project-file", help="the Project instructions text, or - for stdin")
        if name == "match":
            sub.add_argument("--repository", help="the connected repository link")
            sub.add_argument("--jira-project", help="the Jira project key in use")
        if name == "add":
            sub.add_argument("--name", required=True, help="the new system name")
            sub.add_argument("--link", action="append", default=[], help="a link (repeat)")
        if name in ("match", "add"):
            sub.add_argument("--connected", nargs="*", choices=TYPES,
                             help="the link kinds a switched-on connector serves")
    sub = commands.add_parser("classify")
    sub.add_argument("--url", required=True)
    sub.add_argument("--type", choices=TYPES)
    return parser


def run(args, stdin):
    if args.command == "classify":
        entry = {"url": args.url, "type": args.type} if args.type else args.url
        link, reason = classify(entry)
        return {"link": link, "skipped": reason}
    if args.setting_file == "-" and args.project_file == "-":
        raise UsageError("only one of --setting-file and --project-file can read stdin")
    loaded = load(read_source(args.setting_file, stdin), read_source(args.project_file, stdin))
    if args.command == "load":
        return loaded
    if args.command == "add":
        out = add(loaded, args.name, args.link, args.connected)
        out["sentences"] = loaded["sentences"] + out["sentences"]
        out["skipped"] = loaded["skipped"] + out["skipped"]
        return out
    found = match(loaded["systems"], args.repository, args.jira_project)
    found["names"] = list(loaded["systems"])
    found["sentences"] = list(loaded["sentences"])
    found["skipped"] = loaded["skipped"]
    if found["result"] == "one":
        name = found["matched"][0]
        setup, sentences = setup_for(name, loaded["systems"][name], args.connected)
        found["setup"] = setup
        found["sentences"] += sentences
    return found


def main(argv=None, stdin=None):
    try:
        args = build_parser().parse_args(argv)
        if args.command is None:
            raise UsageError("name a command: load, match, add or classify")
        out = run(args, stdin or sys.stdin)
    except UsageError as error:
        sys.stderr.write("usage error: {0}\nRun with --help to print the usage.\n".format(error))
        return 2
    except OSError as error:
        sys.stderr.write("cannot read input: {0}\n".format(error))
        return 2
    sys.stdout.write(json.dumps(out, sort_keys=True, ensure_ascii=False) + "\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
