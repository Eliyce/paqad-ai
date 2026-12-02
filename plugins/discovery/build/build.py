#!/usr/bin/env python3
"""Assemble dist/ for the paqad-product-discovery plugin from a single source of truth.

Standard library only (Python 3.9+). No network. Reads name, description, license and display
text, plus the directory listing scalars, from build/skills.yml and from nowhere else. The version
comes from --version, or else from the repository package.json two levels above the source root.
The build copies each skill plus its declared shared imports into dist/, and generates all four manifests
from those values so no two manifests can disagree (PLG-11). The Claude branch and the dist root,
which is the published plugin repository, also get listing manifests (author, homepage, repository, keywords, display name and the documentation,
support and privacy links) plus the publish files README.md, LICENSE and PRIVACY.md (PLG-12).
The ChatGPT directory branch (dist/hosts/chatgpt-directory) is a native Agent Plugins package: a
root plugin.json with $schema and extensions.com.openai.interface, the same skills tree, a README,
the LICENSE, the privacy policy and assets/logo.png. The directory limits that package must meet
are defined once here; build/check_chatgpt_submission.py imports them.

Guarantees:
  - Fails with a clear error naming the offending import when a SKILL.md references a shared
    file the skill did not declare in skills.yml (PLG-10).
  - Deterministic: two consecutive runs on a clean tree produce byte-identical dist/ output
    (sorted JSON keys, fixed separators, no timestamps).
  - Cleans the dist plugin output at the start of a run so removed inputs do not linger.
  - Fails naming both skills when two skills share a published name.

Host labels: each source SKILL.md description starts with a host prefix (for example
"Chat and Claude Code: ") and the front matter carries a compatibility line. With
--host-labels strip (the default) the build removes exactly that prefix and that line from every
built SKILL.md, so the ChatGPT, ChatGPT directory and Codex packages carry no Claude-only label.
With --host-labels keep they stay, which is what the paqad Claude plugin ships.

The dist/ tree is skills-only. This build never emits agents/, hooks/, commands/, bin/,
.mcp.json, mcp.json or .app.json.
"""

import argparse
import json
import os
import re
import shutil
import sys

# The OpenAI primary manifest carries its host-specific keys under this extension namespace.
# The literal lives here in the build generator, never in shipped skill or shared text.
OPENAI_EXTENSION_KEY = "com.openai"

REQUIRED_SCALARS = ("name", "description", "license", "display_name")

# The host labels a source SKILL.md carries. The prefix opens the description value and the
# compatibility key sits on its own front-matter line.
HOST_LABEL_PREFIXES = ("Chat and Claude Code: ", "Claude Code: ")
HOST_LABEL_MODES = ("strip", "keep")

TARGETS = ("discovery", "paqad")
DEFAULT_TARGET = "discovery"
CHATGPT_DIRECTORY_TARGET = "paqad"
ONLY_OPEN = re.compile(r"^\s*<!-- only: ([\w-]+) -->\s*$")
ONLY_CLOSE = re.compile(r"^\s*<!-- /only -->\s*$")

# The ChatGPT directory branch key under dist/hosts/ (PLG-12), named once so the build, the zip
# packer and the pre-submission check all point at the same folder.
CHATGPT_DIRECTORY_HOST = "chatgpt-directory"

# The Agent Plugins manifest schema the ChatGPT directory package declares in "$schema" (O11).
AGENT_PLUGINS_SCHEMA_URL = "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json"

# The only top-level keys the Agent Plugins schema allows, in the order the package writes them.
AGENT_PLUGINS_MANIFEST_KEYS = (
    "$schema",
    "name",
    "version",
    "description",
    "author",
    "homepage",
    "repository",
    "license",
    "keywords",
    "extensions",
)

# The interface keys the package writes, in order. screenshots, brandColor, brandColorDark and
# composerIcon are deliberately absent (screenshots are rejected for a skills-only package; the
# others have no owner value). termsOfServiceURL is included because the directory requires it.
CHATGPT_INTERFACE_KEYS = (
    "displayName",
    "shortDescription",
    "longDescription",
    "developerName",
    "category",
    "capabilities",
    "defaultPrompt",
    "websiteURL",
    "supportURL",
    "privacyPolicyURL",
    "termsOfServiceURL",
    "logo",
)

# The listing logo inside the package, relative to the plugin root. publish/claude/icon.png fills it.
CHATGPT_LOGO_PATH = "./assets/logo.png"

# The ChatGPT directory categories (exact case).
CHATGPT_CATEGORIES = (
    "Productivity",
    "Creativity",
    "Developer Tools",
    "Business & Operations",
    "Data & Analytics",
    "Communication",
    "Education & Research",
    "Security",
    "Finance",
    "Healthcare",
    "Travel",
    "Entertainment",
    "Other",
)

# Every documented ChatGPT directory limit (OpenAI plugin submission docs and the Agent Plugins
# schema, fetched 2026-10-16), defined once. Lengths are characters, sizes are bytes.
CHATGPT_LIMITS = {
    "display_name": 30,
    "short_description": 30,
    "long_description": 4000,
    "developer_name": 80,
    "capabilities_count": 20,
    "capability_length": 120,
    "default_prompts_count": 3,
    "default_prompt_length": 128,
    "manifest_name": 64,
    "manifest_version": 64,
    "manifest_description": 1024,
    "author_name": 120,
    "author_email": 320,
    "manifest_url": 2048,
    "interface_url": 1024,
    "zip_compressed_bytes": 100000000,
    "zip_uncompressed_bytes": 536870912,
    "zip_entries": 5000,
    "path_segments": 20,
    "asset_bytes": 5242880,
    "asset_min_px": 48,
    "asset_max_px": 4096,
    "brand_contrast": 2.0,
    "qualified_skill_name": 64,
    "skill_description": 1024,
}

# The ChatGPT directory listing scalars (PLG-11). Each must be non-empty; there is no silent
# default. default_prompts and capabilities are pipe-separated lists.
CHATGPT_DIRECTORY_SCALARS = (
    "short_description",
    "long_description",
    "category",
    "default_prompts",
    "capabilities",
)

# The directory listing scalars (PLG-11). Each must be non-empty; there is no silent default.
LISTING_SCALARS = (
    "author",
    "author_email",
    "repository",
    "homepage",
    "documentation_url",
    "support_url",
    "privacy_policy_url",
    "terms_of_service_url",
    "keywords",
)

# The plugin setting scalars (PLG-11): the title and description of the one systems option the
# Claude branch plugin manifest declares under userConfig. Each must be non-empty.
SETTING_SCALARS = ("systems_title", "systems_description")

# Listing scalars that are links and must use https.
LISTING_URL_SCALARS = (
    "repository",
    "homepage",
    "documentation_url",
    "support_url",
    "privacy_policy_url",
    "terms_of_service_url",
)

# The plugins-directory convention, defined once (a plugin lives at plugins/<name>) so the two
# places that need it (the marketplace "source" string and the on-disk plugin directory) can
# never drift apart.
PLUGINS_DIR = "plugins"

# Where the combined dist adds per-host branches (PLG-12). The combined dist/ root stays
# byte-identical; the branches live only under dist/hosts/<host>/ (CI-8).
HOSTS_DIR = "hosts"

# Per-host distribution branches (PLG-12). Each branch is emitted from the one source (skills.yml)
# and carries only the marketplace/manifest files that host actually reads, plus the identical
# skills tree. The host names live here in the build generator only; the CI-4 neutral-wording scan
# walks skills/ and shared/, not build/, so naming the hosts here is allowed.
#
# Each entry maps a relative manifest path (with {name} filled from skills.yml) to which generated
# manifest fills it: "marketplace" and "plugin" are the .claude-plugin layout the ChatGPT branch
# reads; "claude_marketplace" and "claude_plugin" are the same manifests plus the documented
# directory listing fields, for the Claude branch only; "openai" is the OpenAI primary manifest
# (extensions.com.openai) the Codex branch reads; "chatgpt_directory" is the native Agent Plugins
# manifest of the ChatGPT directory package. No branch emits agents/, hooks/, commands/, bin/,
# .mcp.json, mcp.json or .app.json.
HOST_BRANCHES = {
    "claude": [
        (".claude-plugin/marketplace.json", "claude_marketplace"),
        ("{plugins}/{name}/.claude-plugin/plugin.json", "claude_plugin"),
    ],
    "chatgpt": [
        (".claude-plugin/marketplace.json", "marketplace"),
        ("{plugins}/{name}/.claude-plugin/plugin.json", "plugin"),
    ],
    "codex": [
        (".agents/plugins/marketplace.json", "marketplace"),
        ("{plugins}/{name}/plugin.json", "openai"),
    ],
    CHATGPT_DIRECTORY_HOST: [
        ("{plugins}/{name}/plugin.json", "chatgpt_directory"),
    ],
}

# Manifest kinds written in their documented key order instead of sorted keys. Insertion order is
# fixed by the generator, so the output stays deterministic.
ORDERED_MANIFEST_KINDS = ("chatgpt_directory",)

# Per-host publish files (PLG-12): each source file, relative to the source root, is copied to
# every listed target inside dist/hosts/<host>/. The Claude branch is the root of the public
# directory repo, so it needs a README, a LICENSE and the privacy policy. The ChatGPT directory
# branch carries the same files inside its plugin root, which is what the submission zip packs.
HOST_PUBLISH_FILES = {
    "claude": [
        ("publish/claude/README.md", ("README.md", "{plugins}/{name}/README.md")),
        ("publish/claude/LICENSE", ("LICENSE", "{plugins}/{name}/LICENSE")),
        ("publish/claude/PRIVACY.md", ("PRIVACY.md",)),
        ("publish/claude/TERMS.md", ("TERMS.md",)),
        ("publish/claude/icon.png", ("{plugins}/{name}/.claude-plugin/icon.png",)),
    ],
    CHATGPT_DIRECTORY_HOST: [
        ("publish/chatgpt/README.md", ("{plugins}/{name}/README.md",)),
        ("publish/claude/LICENSE", ("{plugins}/{name}/LICENSE",)),
        ("publish/claude/PRIVACY.md", ("{plugins}/{name}/PRIVACY.md",)),
        ("publish/claude/TERMS.md", ("{plugins}/{name}/TERMS.md",)),
        ("publish/claude/icon.png", ("{plugins}/{name}/" + CHATGPT_LOGO_PATH[2:],)),
    ],
}

# File names copy_tree never copies, so OS cruft never reaches dist/.
SKIPPED_FILE_NAMES = (".DS_Store",)


def plugin_rel_path(name):
    """Return the plugin path relative to the dist root, forward-slashed for manifests."""
    return "{0}/{1}".format(PLUGINS_DIR, name)


def plugin_dir_path(dist_root, name):
    """Return the absolute plugin directory inside dist_root."""
    return os.path.join(dist_root, PLUGINS_DIR, name)


class BuildError(Exception):
    """Raised when the build cannot proceed; carries a human-readable message."""


# --------------------------------------------------------------------------- config parsing


def _unquote(value):
    value = value.strip()
    if len(value) >= 2 and value[0] == value[-1] and value[0] in ("'", '"'):
        return value[1:-1]
    return value


def _parse_skills_list(lines, i, n):
    skills = []
    current = None
    list_key = "imports"
    while i < n:
        raw = lines[i]
        stripped = raw.strip()
        if not stripped or stripped.startswith("#"):
            i += 1
            continue
        indent = len(raw) - len(raw.lstrip(" "))
        if indent == 0:
            break
        if indent == 2 and stripped.startswith("- "):
            item = stripped[2:].strip()
            key, sep, value = item.partition(":")
            if not sep or key.strip() != "name":
                raise BuildError(
                    "skills.yml line {0}: expected '- name: <skill>'".format(i + 1)
                )
            current = {"name": _unquote(value), "publish": None, "imports": [], "targets": None}
            list_key = "imports"
            skills.append(current)
            i += 1
            continue
        if indent == 4 and stripped == "imports:":
            list_key = "imports"
            i += 1
            continue
        if indent == 4 and stripped == "targets:":
            if current is None:
                raise BuildError(
                    "skills.yml line {0}: targets before any skill".format(i + 1)
                )
            list_key = "targets"
            current["targets"] = []
            i += 1
            continue
        if indent == 4 and stripped.startswith("publish:"):
            if current is None:
                raise BuildError(
                    "skills.yml line {0}: publish before any skill".format(i + 1)
                )
            current["publish"] = _unquote(stripped[len("publish:"):])
            i += 1
            continue
        if indent == 6 and stripped.startswith("- "):
            if current is None:
                raise BuildError("skills.yml line {0}: import before any skill".format(i + 1))
            current[list_key].append(_unquote(stripped[2:]))
            i += 1
            continue
        raise BuildError("skills.yml line {0}: unexpected content {1!r}".format(i + 1, raw))
    return skills, i


def parse_skills_yml(text):
    """Parse the restricted flat-mapping-plus-skills-list shape used by skills.yml."""
    config = {}
    lines = text.splitlines()
    i = 0
    n = len(lines)
    while i < n:
        raw = lines[i]
        stripped = raw.strip()
        if not stripped or stripped.startswith("#"):
            i += 1
            continue
        indent = len(raw) - len(raw.lstrip(" "))
        if indent != 0:
            raise BuildError("skills.yml line {0}: unexpected indentation".format(i + 1))
        key, sep, value = stripped.partition(":")
        if not sep:
            raise BuildError("skills.yml line {0}: expected 'key: value'".format(i + 1))
        key = key.strip()
        if key == "skills" and not value.strip():
            skills, i = _parse_skills_list(lines, i + 1, n)
            config["skills"] = skills
            continue
        config[key] = _unquote(value)
        i += 1
    return config


def resolve_targets(skills):
    for skill in skills:
        if skill.get("targets") is None:
            skill["targets"] = list(TARGETS)
            continue
        if not skill["targets"]:
            raise BuildError(
                "skills.yml skill '{0}' lists no target under targets".format(skill["name"])
            )
        for target in skill["targets"]:
            if target not in TARGETS:
                raise BuildError(
                    "skills.yml skill '{0}' has unknown target '{1}'; use one of {2}".format(
                        skill["name"], target, ", ".join(TARGETS)
                    )
                )


def check_target(target):
    if target not in TARGETS:
        raise BuildError(
            "--target must be one of {0}, got {1!r}".format(", ".join(TARGETS), target)
        )


def target_config(config, target):
    check_target(target)
    selected = dict(config)
    selected["skills"] = [skill for skill in config["skills"] if target in skill["targets"]]
    return selected


def apply_target_blocks(text, target, where):
    out = []
    block = None
    for number, line in enumerate(text.splitlines(True), 1):
        opened = ONLY_OPEN.match(line)
        if opened:
            if block is not None:
                raise BuildError(
                    "{0} line {1}: an only block opens inside another".format(where, number)
                )
            if opened.group(1) not in TARGETS:
                raise BuildError(
                    "{0} line {1}: unknown only target '{2}'".format(where, number, opened.group(1))
                )
            block = opened.group(1)
            continue
        if ONLY_CLOSE.match(line):
            if block is None:
                raise BuildError(
                    "{0} line {1}: '<!-- /only -->' closes no only block".format(where, number)
                )
            block = None
            continue
        if block is None or block == target:
            out.append(line)
    if block is not None:
        raise BuildError("{0}: an only block for '{1}' is never closed".format(where, block))
    return "".join(out)


def published_name(skill):
    """Return the skill's published name (the publish field, or the source name when absent)."""
    return skill.get("publish") or skill["name"]


def rewrite_skill_md(text, name_map):
    """Rewrite source skill names to their published names across a markdown file's whole text.

    One left-to-right re.sub over the text. The alternation lists every source name ordered
    longest-first so a shorter name can never match inside a longer one, and each occurrence is
    guarded by a non-word-and-non-hyphen lookbehind and lookahead so an embedded name is left
    alone: the plugin name 'paqad-product-discovery' never matches 'product-discovery'. re.sub
    never scans its own replacements, so a published name that equals another source name is
    not rewritten twice. This one pass fixes the front-matter 'name:' line and every sibling
    reference in the body together.
    """
    if not name_map:
        return text
    sources = sorted(name_map, key=len, reverse=True)
    pattern = re.compile(
        r"(?<![\w-])(?:" + "|".join(re.escape(s) for s in sources) + r")(?![\w-])"
    )
    return pattern.sub(lambda m: name_map[m.group(0)], text)


def strip_host_labels(text):
    """Remove the host label prefix from the description and the compatibility line.

    Only the front matter (between the first two '---' lines) is touched. The description keeps
    its quoting; only the prefix right after the opening quote, or at the start of a plain value,
    is removed. Everything else in the file stays byte for byte.
    """
    lines = text.splitlines(True)
    if not lines or lines[0].rstrip("\r\n") != "---":
        return text
    out = [lines[0]]
    in_front = True
    for line in lines[1:]:
        if in_front and line.rstrip("\r\n") == "---":
            in_front = False
            out.append(line)
            continue
        if in_front and line.startswith("compatibility:"):
            continue
        if in_front and line.startswith("description:"):
            line = _strip_description_prefix(line)
        out.append(line)
    return "".join(out)


def _strip_description_prefix(line):
    head = "description:"
    rest = line[len(head):]
    value = rest.lstrip(" ")
    spaces = rest[: len(rest) - len(value)]
    quote = value[:1] if value[:1] in ("'", '"') else ""
    body = value[len(quote):]
    for prefix in HOST_LABEL_PREFIXES:
        if body.startswith(prefix):
            return head + spaces + quote + body[len(prefix):]
    return line


def check_unique_published_names(skills):
    """Fail naming both skills when two skills publish under the same name."""
    seen = {}
    for skill in skills:
        published = published_name(skill)
        if published in seen:
            raise BuildError(
                "skills '{0}' and '{1}' share the published name '{2}' in build/skills.yml; "
                "give each a unique publish name".format(seen[published], skill["name"], published)
            )
        seen[published] = skill["name"]


def package_json_path(source_root):
    """The repository package.json two levels above the discovery source root."""
    repo_root = os.path.dirname(os.path.dirname(os.path.abspath(source_root)))
    return os.path.join(repo_root, "package.json")


def read_package_version(source_root):
    """Read the version from the repository package.json; fail naming the file when absent."""
    path = package_json_path(source_root)
    try:
        with open(path, "r", encoding="utf-8") as handle:
            data = json.load(handle)
    except FileNotFoundError:
        raise BuildError(
            "no version given and {0} was not found; pass --version or build from the "
            "repository checkout".format(path)
        )
    except ValueError as exc:
        raise BuildError("{0} is not valid JSON: {1}".format(path, exc))
    version = data.get("version") if isinstance(data, dict) else None
    if not isinstance(version, str) or not version.strip():
        raise BuildError("{0} has no version; pass --version or add one".format(path))
    return version.strip()


def parse_keywords(text):
    """Split the comma-separated keywords scalar into a list, dropping empty entries."""
    keywords = [part.strip() for part in text.split(",") if part.strip()]
    if not keywords:
        raise BuildError("skills.yml 'keywords' has no keyword after splitting on commas")
    return keywords


def parse_pipe_list(text, field):
    """Split a pipe-separated list scalar into trimmed entries; an empty entry fails the build."""
    entries = [part.strip() for part in text.split("|")]
    if any(not entry for entry in entries):
        raise BuildError(
            "skills.yml '{0}' has an empty entry after splitting on '|'; remove the extra "
            "'|' or fill the entry".format(field)
        )
    return entries


def _check_length(field, value, limit):
    if len(value) > limit:
        raise BuildError(
            "skills.yml '{0}' is {1} characters; the limit is {2}".format(field, len(value), limit)
        )


def check_chatgpt_directory_scalars(config):
    """Require the ChatGPT directory scalars and hold them, display_name and author to the
    directory limits (CHATGPT_LIMITS). Replaces the two list scalars with their parsed lists."""
    for field in CHATGPT_DIRECTORY_SCALARS:
        if not config.get(field):
            raise BuildError("skills.yml is missing a non-empty '{0}'".format(field))
    if config["category"] not in CHATGPT_CATEGORIES:
        raise BuildError(
            "skills.yml 'category' must be one of {0}, got {1!r}".format(
                ", ".join(CHATGPT_CATEGORIES), config["category"]
            )
        )
    _check_length("display_name", config["display_name"], CHATGPT_LIMITS["display_name"])
    _check_length("author", config["author"], CHATGPT_LIMITS["developer_name"])
    _check_length(
        "short_description", config["short_description"], CHATGPT_LIMITS["short_description"]
    )
    _check_length(
        "long_description", config["long_description"], CHATGPT_LIMITS["long_description"]
    )
    prompts = parse_pipe_list(config["default_prompts"], "default_prompts")
    if len(prompts) > CHATGPT_LIMITS["default_prompts_count"]:
        raise BuildError(
            "skills.yml 'default_prompts' has {0} entries; the limit is {1}".format(
                len(prompts), CHATGPT_LIMITS["default_prompts_count"]
            )
        )
    if len(set(prompts)) != len(prompts):
        raise BuildError("skills.yml 'default_prompts' has a duplicate entry")
    for prompt in prompts:
        if "@" in prompt:
            raise BuildError(
                "skills.yml 'default_prompts' entry {0!r} contains '@'; prompts may not "
                "mention anything".format(prompt)
            )
        _check_length("default_prompts", prompt, CHATGPT_LIMITS["default_prompt_length"])
    capabilities = parse_pipe_list(config["capabilities"], "capabilities")
    if len(capabilities) > CHATGPT_LIMITS["capabilities_count"]:
        raise BuildError(
            "skills.yml 'capabilities' has {0} entries; the limit is {1}".format(
                len(capabilities), CHATGPT_LIMITS["capabilities_count"]
            )
        )
    for capability in capabilities:
        _check_length("capabilities", capability, CHATGPT_LIMITS["capability_length"])
    config["default_prompts"] = prompts
    config["capabilities"] = capabilities


def check_listing_scalars(config):
    """Require every listing scalar (no default) and https on every listing link."""
    for field in LISTING_SCALARS:
        if not config.get(field):
            raise BuildError("skills.yml is missing a non-empty '{0}'".format(field))
    for field in LISTING_URL_SCALARS:
        if not config[field].startswith("https://"):
            raise BuildError(
                "skills.yml '{0}' must start with https://, got {1!r}".format(
                    field, config[field]
                )
            )


def load_config(skills_yml_path, version=None):
    """Read skills.yml and attach the version (the argument, else the repository package.json)."""
    with open(skills_yml_path, "r", encoding="utf-8") as handle:
        config = parse_skills_yml(handle.read())
    if "version" in config:
        raise BuildError(
            "build/skills.yml must not set a version; it comes from --version or the repository "
            "package.json"
        )
    for field in REQUIRED_SCALARS:
        if not config.get(field):
            raise BuildError("skills.yml is missing a non-empty '{0}'".format(field))
    check_listing_scalars(config)
    for field in SETTING_SCALARS:
        if not config.get(field):
            raise BuildError("skills.yml is missing a non-empty '{0}'".format(field))
    config["keywords"] = parse_keywords(config["keywords"])
    check_chatgpt_directory_scalars(config)
    if not config.get("skills"):
        raise BuildError("skills.yml declares no skills")
    check_unique_published_names(config["skills"])
    resolve_targets(config["skills"])
    if version is not None:
        if not str(version).strip():
            raise BuildError("--version is empty")
        config["version"] = str(version).strip()
    else:
        source_root = os.path.dirname(os.path.dirname(os.path.abspath(skills_yml_path)))
        config["version"] = read_package_version(source_root)
    return config


# --------------------------------------------------------------------------- shared imports


def list_shared_files(shared_root):
    """Return the set of shared file paths (relative, forward-slash) available under shared/."""
    found = set()
    if not os.path.isdir(shared_root):
        return found
    for dirpath, dirnames, filenames in os.walk(shared_root):
        dirnames.sort()
        for name in filenames:
            full = os.path.join(dirpath, name)
            rel = os.path.relpath(full, shared_root).replace(os.sep, "/")
            found.add(rel)
    return found


def undeclared_shared_imports(skill_md_text, declared, shared_files):
    """Return shared files a SKILL.md references but did not declare in skills.yml."""
    undeclared = []
    for shared_rel in sorted(shared_files):
        if shared_rel in skill_md_text and shared_rel not in declared:
            undeclared.append(shared_rel)
    return undeclared


# --------------------------------------------------------------------------- copying


def copy_tree(src, dst):
    """Deterministically copy a directory tree, creating parents as needed.

    Excludes __pycache__ directories, *.pyc files and .DS_Store files so build and OS cruft never
    reaches dist/ and cannot threaten byte-identical repeat builds.
    """
    for dirpath, dirnames, filenames in os.walk(src):
        # Prune bytecode caches in place so os.walk does not descend into or recreate them.
        dirnames[:] = sorted(d for d in dirnames if d != "__pycache__")
        rel = os.path.relpath(dirpath, src)
        target_dir = dst if rel == "." else os.path.join(dst, rel)
        os.makedirs(target_dir, exist_ok=True)
        for name in sorted(filenames):
            if name.endswith(".pyc") or name in SKIPPED_FILE_NAMES:
                continue
            shutil.copyfile(os.path.join(dirpath, name), os.path.join(target_dir, name))


def write_json(path, data, sort_keys=True):
    text = json.dumps(data, sort_keys=sort_keys, indent=2, separators=(",", ": ")) + "\n"
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as handle:
        handle.write(text)


# --------------------------------------------------------------------------- manifests


def build_manifests(config):
    name = config["name"]
    manifest_name = config.get("manifest_name") or name
    version = config["version"]
    description = config["description"]
    license_id = config["license"]
    display_name = config["display_name"]
    skill_names = [published_name(skill) for skill in config["skills"]]

    marketplace = {
        "name": name,
        "owner": {"name": config["author"]},
        "plugins": [
            {
                "name": name,
                "source": "./{0}".format(plugin_rel_path(name)),
                "description": description,
                "version": version,
            }
        ],
    }
    plugin_manifest = {
        "name": manifest_name,
        "version": version,
        "description": description,
        "license": license_id,
    }
    openai_manifest = {
        "name": manifest_name,
        "version": version,
        "description": description,
        "license": license_id,
        "extensions": {
            OPENAI_EXTENSION_KEY: {
                "display_name": display_name,
                "skills": skill_names,
            }
        },
    }
    return marketplace, plugin_manifest, openai_manifest


def build_user_config(config):
    """Return the plugin options: the one non-sensitive, optional systems string (PLG-11)."""
    return {
        "systems": {
            "type": "string",
            "title": config["systems_title"],
            "description": config["systems_description"],
            "sensitive": False,
            "required": False,
        }
    }


def build_claude_listing_manifests(config):
    """Return (marketplace, plugin_manifest) for the Claude branch: the base manifests plus only
    the documented directory listing fields and the systems option, every value read from
    skills.yml (PLG-11). The other hosts' manifests never carry the option."""
    base_marketplace, base_plugin, _ = build_manifests(config)
    author = {"name": config["author"], "email": config["author_email"]}
    plugin_manifest = dict(base_plugin)
    plugin_manifest.update(
        {
            "author": author,
            "homepage": config["homepage"],
            "repository": config["repository"],
            "keywords": list(config["keywords"]),
            "displayName": config["display_name"],
            "documentationUrl": config["documentation_url"],
            "supportUrl": config["support_url"],
            "privacyPolicyUrl": config["privacy_policy_url"],
            "termsOfServiceUrl": config["terms_of_service_url"],
            "userConfig": build_user_config(config),
        }
    )
    marketplace = dict(base_marketplace)
    marketplace["owner"] = dict(author)
    marketplace["metadata"] = {"description": config["description"]}
    return marketplace, plugin_manifest


def build_chatgpt_directory_manifest(config):
    """Return the native Agent Plugins plugin.json of the ChatGPT directory package.

    Exactly the AGENT_PLUGINS_MANIFEST_KEYS at the top level and the CHATGPT_INTERFACE_KEYS under
    extensions.com.openai.interface, in that order, every value read from skills.yml or from one
    constant in this file (PLG-11). author carries no url because skills.yml has no source for it.
    """
    interface_values = {
        "displayName": config["display_name"],
        "shortDescription": config["short_description"],
        "longDescription": config["long_description"],
        "developerName": config["author"],
        "category": config["category"],
        "capabilities": list(config["capabilities"]),
        "defaultPrompt": list(config["default_prompts"]),
        "websiteURL": config["homepage"],
        "supportURL": config["support_url"],
        "privacyPolicyURL": config["privacy_policy_url"],
        "termsOfServiceURL": config["terms_of_service_url"],
        "logo": CHATGPT_LOGO_PATH,
    }
    interface = {key: interface_values[key] for key in CHATGPT_INTERFACE_KEYS}
    values = {
        "$schema": AGENT_PLUGINS_SCHEMA_URL,
        "name": config["name"],
        "version": config["version"],
        "description": config["description"],
        "author": {"name": config["author"], "email": config["author_email"]},
        "homepage": config["homepage"],
        "repository": config["repository"],
        "license": config["license"],
        "keywords": list(config["keywords"]),
        "extensions": {OPENAI_EXTENSION_KEY: {"interface": interface}},
    }
    return {key: values[key] for key in AGENT_PLUGINS_MANIFEST_KEYS}


# --------------------------------------------------------------------------- host branches


def copy_publish_files(source_root, branch_root, host, name):
    """Copy the host's publish files into its branch; a missing source fails the build."""
    for source_rel, targets in HOST_PUBLISH_FILES.get(host, []):
        source = os.path.join(source_root, *source_rel.split("/"))
        if not os.path.isfile(source):
            raise BuildError("publish file not found: {0}".format(source_rel))
        for target_template in targets:
            target_rel = target_template.format(plugins=PLUGINS_DIR, name=name)
            target = os.path.join(branch_root, *target_rel.split("/"))
            os.makedirs(os.path.dirname(target), exist_ok=True)
            shutil.copyfile(source, target)


def emit_host_branches(source_root, dist_root, config, combined_plugin_dir, all_skills,
                       host_labels="strip"):
    """Emit the per-host branches under dist/hosts/<host>/ from the one source (PLG-12).

    Reuses build_manifests() so every branch's manifests are generated from the same name, version
    and description as the combined dist (PLG-11), and reuses copy_tree() to copy the already
    assembled combined skills tree into each branch so every branch's skills tree is byte-identical
    to the combined dist, except the ChatGPT directory branch, which always carries every skill
    built for CHATGPT_DIRECTORY_TARGET. The combined dist/ root is left untouched. Each branch then gets its
    host's publish files (HOST_PUBLISH_FILES): the Claude and ChatGPT directory branches.
    """
    name = config["name"]
    marketplace, plugin_manifest, openai_manifest = build_manifests(config)
    claude_marketplace, claude_plugin = build_claude_listing_manifests(config)
    manifests = {
        "marketplace": marketplace,
        "plugin": plugin_manifest,
        "openai": openai_manifest,
        "claude_marketplace": claude_marketplace,
        "claude_plugin": claude_plugin,
        "chatgpt_directory": build_chatgpt_directory_manifest(config),
    }
    combined_skills = os.path.join(combined_plugin_dir, "skills")
    for host in sorted(HOST_BRANCHES):
        branch_root = os.path.join(dist_root, HOSTS_DIR, host)
        branch_plugin = plugin_dir_path(branch_root, name)
        if host == CHATGPT_DIRECTORY_HOST:
            directory_skills = [
                skill for skill in all_skills if CHATGPT_DIRECTORY_TARGET in skill["targets"]
            ]
            assemble_skills(
                source_root,
                os.path.join(branch_plugin, "skills"),
                directory_skills,
                all_skills,
                CHATGPT_DIRECTORY_TARGET,
                host_labels,
            )
        else:
            copy_tree(combined_skills, os.path.join(branch_plugin, "skills"))
        for rel_template, which in HOST_BRANCHES[host]:
            rel = rel_template.format(plugins=PLUGINS_DIR, name=name)
            write_json(
                os.path.join(branch_root, *rel.split("/")),
                manifests[which],
                sort_keys=which not in ORDERED_MANIFEST_KINDS,
            )
        copy_publish_files(source_root, branch_root, host, name)


def finish_markdown(skill_dir, name_map, target, host_labels):
    skill_md = os.path.join(skill_dir, "SKILL.md")
    for dirpath, dirnames, filenames in os.walk(skill_dir):
        dirnames.sort()
        for name in sorted(filenames):
            path = os.path.join(dirpath, name)
            if not name.endswith(".md"):
                continue
            with open(path, "r", encoding="utf-8") as handle:
                text = handle.read()
            where = os.path.relpath(path, os.path.dirname(skill_dir)).replace(os.sep, "/")
            rewritten = apply_target_blocks(text, target, where)
            rewritten = rewrite_skill_md(rewritten, name_map)
            if path == skill_md and host_labels == "strip":
                rewritten = strip_host_labels(rewritten)
            if rewritten != text:
                with open(path, "w", encoding="utf-8") as handle:
                    handle.write(rewritten)


# --------------------------------------------------------------------------- build


def assemble_skills(source_root, skills_dir, skills, all_skills, target, host_labels):
    shared_root = os.path.join(source_root, "shared")
    shared_files = list_shared_files(shared_root)
    name_map = {skill["name"]: published_name(skill) for skill in all_skills}
    for skill in skills:
        skill_name = skill["name"]
        declared = list(skill["imports"])
        src_skill = os.path.join(source_root, "skills", skill_name)
        if not os.path.isdir(src_skill):
            raise BuildError("skill folder not found: skills/{0}".format(skill_name))

        skill_md_path = os.path.join(src_skill, "SKILL.md")
        if not os.path.isfile(skill_md_path):
            raise BuildError("skills/{0}/SKILL.md is missing".format(skill_name))
        with open(skill_md_path, "r", encoding="utf-8") as handle:
            skill_md_text = handle.read()

        undeclared = undeclared_shared_imports(skill_md_text, declared, shared_files)
        if undeclared:
            raise BuildError(
                "skills/{0}/SKILL.md references undeclared shared import(s): {1}. "
                "Declare them under this skill's imports in build/skills.yml.".format(
                    skill_name, ", ".join(undeclared)
                )
            )

        dst_skill = os.path.join(skills_dir, published_name(skill))
        copy_tree(src_skill, dst_skill)

        for shared_rel in declared:
            if shared_rel not in shared_files:
                raise BuildError(
                    "skills/{0} declares shared import '{1}' but shared/{1} does not "
                    "exist".format(skill_name, shared_rel)
                )
            src = os.path.join(shared_root, shared_rel.replace("/", os.sep))
            dst = os.path.join(dst_skill, shared_rel.replace("/", os.sep))
            os.makedirs(os.path.dirname(dst), exist_ok=True)
            shutil.copyfile(src, dst)

        finish_markdown(dst_skill, name_map, target, host_labels)


def build(source_root, dist_root, version=None, host_labels="strip", target=DEFAULT_TARGET):
    if host_labels not in HOST_LABEL_MODES:
        raise BuildError(
            "--host-labels must be one of {0}, got {1!r}".format(
                ", ".join(HOST_LABEL_MODES), host_labels
            )
        )
    check_target(target)
    skills_yml = os.path.join(source_root, "build", "skills.yml")
    full_config = load_config(skills_yml, version)
    config = target_config(full_config, target)
    all_skills = full_config["skills"]
    name = config["name"]
    plugin_dir = plugin_dir_path(dist_root, name)

    if os.path.isdir(dist_root):
        shutil.rmtree(dist_root)

    assemble_skills(
        source_root,
        os.path.join(plugin_dir, "skills"),
        config["skills"],
        all_skills,
        target,
        host_labels,
    )

    marketplace, _, openai_manifest = build_manifests(config)
    claude_marketplace, claude_plugin = build_claude_listing_manifests(config)
    write_json(os.path.join(dist_root, ".claude-plugin", "marketplace.json"), claude_marketplace)
    write_json(os.path.join(dist_root, ".agents", "plugins", "marketplace.json"), marketplace)
    write_json(os.path.join(plugin_dir, ".claude-plugin", "plugin.json"), claude_plugin)
    write_json(os.path.join(plugin_dir, "plugin.json"), openai_manifest)
    copy_publish_files(source_root, dist_root, "claude", name)

    emit_host_branches(source_root, dist_root, config, plugin_dir, all_skills, host_labels)

    return dist_root


def main(argv=None):
    parser = argparse.ArgumentParser(description="Build dist/ from build/skills.yml.")
    here = os.path.dirname(os.path.abspath(__file__))
    default_source = os.path.dirname(here)
    parser.add_argument("--source", default=default_source, help="repository source root")
    parser.add_argument("--dist", default=None, help="output dist root (default <source>/dist)")
    parser.add_argument(
        "--version",
        default=None,
        help="version for the manifests (default: the repository package.json version)",
    )
    parser.add_argument(
        "--host-labels",
        choices=HOST_LABEL_MODES,
        default="strip",
        help="strip (default) removes the host label prefix and compatibility line from each "
        "built SKILL.md; keep leaves them for the paqad Claude plugin",
    )
    parser.add_argument(
        "--target",
        choices=TARGETS,
        default=DEFAULT_TARGET,
        help="discovery (default) builds the published discovery plugin; paqad builds every "
        "skill for the paqad plugin",
    )
    args = parser.parse_args(argv)
    dist_root = args.dist or os.path.join(args.source, "dist")
    try:
        build(
            args.source,
            dist_root,
            version=args.version,
            host_labels=args.host_labels,
            target=args.target,
        )
    except BuildError as exc:
        sys.stderr.write("build failed: {0}\n".format(exc))
        return 1
    sys.stdout.write("build ok: {0}\n".format(dist_root))
    return 0


if __name__ == "__main__":
    sys.exit(main())
