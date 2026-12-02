#!/usr/bin/env python3
"""copy-docs (#930, Part C): skills/copy-docs/scripts/plan_copy.py.

Standard library only (Python 3.9+). No network. Writes only under a temporary folder. The test
names carry the spec criterion they prove as ac_<n> (issue #930, criteria AC-1 to AC-31).
"""

import io
import json
import os
import shutil
import sys
import tempfile
import unittest
import zipfile
from contextlib import redirect_stderr, redirect_stdout

HERE = os.path.dirname(os.path.abspath(__file__))
REPO_ROOT = os.path.dirname(os.path.dirname(HERE))
for extra in (os.path.join(REPO_ROOT, "shared", "scripts"),
              os.path.join(REPO_ROOT, "skills", "copy-docs", "scripts")):
    if extra not in sys.path:
        sys.path.insert(0, extra)

import docs_stamp  # noqa: E402
import plan_copy  # noqa: E402

REPO = "acme/shop"
DATE = "2026-11-01"
COMMIT = "1a2b3c4"
DOCS = {
    "returns/index/summary.md": "# Returns\n\nShoppers send items back.\n",
    "returns/features/refund/business.md": "Intro\n\n## Overview\n\nRefunds go back to the card.\n",
    "members/index/summary.md": "# Overview\n\nMembers hold an account.\n",
    "members/notes.txt": "not a doc\n",
}


def read_bytes(path):
    with open(path, "rb") as handle:
        return handle.read()


def run_cli(argv):
    out, err = io.StringIO(), io.StringIO()
    with redirect_stdout(out), redirect_stderr(err):
        code = plan_copy.main(argv)
    return code, out.getvalue(), err.getvalue()


class CopyDocsTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.root = os.path.join(self.tmp, "repo")
        for rel, text in DOCS.items():
            path = os.path.join(self.root, "docs", "modules", *rel.split("/"))
            os.makedirs(os.path.dirname(path), exist_ok=True)
            with open(path, "w", encoding="utf-8") as handle:
                handle.write(text)

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def plan(self, existing=None):
        return plan_copy.plan(self.root, REPO, DATE, COMMIT, existing, "Confluence space SHOP")

    def store(self, planned, last_modified=DATE):
        """The pages a store holds after writing the plan: id, title, url and the first line."""
        return [{"id": str(index), "title": page["title"], "url": "https://w/" + str(index),
                 "first_line": page["body"].splitlines()[0], "last_modified": last_modified}
                for index, page in enumerate(planned["pages"])]

    def write(self, name, data):
        path = os.path.join(self.tmp, name)
        with open(path, "w", encoding="utf-8") as handle:
            json.dump(data, handle)
        return path

    def test_ac_17_one_stamped_page_per_doc_under_its_module_parent(self):
        planned = self.plan()
        titles = [(page["title"], page["parent_path"]) for page in planned["pages"]]
        self.assertEqual(titles, [
            ("members", None),
            ("members: Overview", "docs/modules/members"),
            ("returns", None),
            ("returns: Overview", "docs/modules/returns"),
            ("returns: Returns", "docs/modules/returns"),
        ])
        for page in planned["pages"]:
            stamp = docs_stamp.parse(page["body"])
            self.assertEqual(stamp, {"repo": REPO, "path": page["path"], "date": DATE,
                                     "commit": COMMIT})
            self.assertEqual(page["action"], "new")
        self.assertEqual(planned["counts"]["new"], 5)
        self.assertIn("Target: Confluence space SHOP", planned["table"])
        self.assertIn("| returns | returns: Returns | new |", planned["table"])

    def test_ac_17_a_second_run_updates_the_same_pages_and_creates_none(self):
        first = self.plan()
        second = self.plan(self.store(first))
        self.assertEqual(second["counts"], {"new": 0, "update": 5, "edited": 0, "blocked": 0})
        self.assertEqual([page["page_id"] for page in second["pages"]], ["0", "1", "2", "3", "4"])

    def test_ac_24_same_first_headings_in_two_modules_get_unique_titles(self):
        titles = [page["title"] for page in self.plan()["pages"]]
        self.assertIn("members: Overview", titles)
        self.assertIn("returns: Overview", titles)
        self.assertEqual(len(titles), len(set(titles)))

    def test_ac_21_a_same_titled_page_without_the_copy_line_is_blocked(self):
        existing = [{"id": "9", "title": "Returns: returns", "url": "https://w/9",
                     "first_line": "Somebody removed the line"},
                    {"id": "8", "title": "returns: Returns", "url": "https://w/8",
                     "first_line": "Copied from the other/repo repository, docs/modules/returns/"
                     "index/summary.md, on 2026-10-01 at version abc1234. Edit the docs in the "
                     "repository, not here."}]
        planned = self.plan(existing)
        actions = {page["title"]: page["action"] for page in planned["pages"]}
        self.assertEqual(actions["returns: Returns"], "blocked")
        self.assertEqual(planned["counts"]["new"], 4)
        self.assertIn("blocked: a page with this title has no copy line", planned["table"])

    def test_ac_22_a_page_changed_after_its_copy_date_is_flagged(self):
        first = self.plan()
        store = self.store(first, last_modified="2026-11-20T10:00:00Z")
        store[1].pop("last_modified")
        second = self.plan(store)
        self.assertEqual(second["pages"][0]["action"], "edited")
        self.assertIn("edited in the store (will be replaced)", second["table"])
        self.assertEqual(second["pages"][1]["action"], "update")
        self.assertIn("update, edits cannot be checked", second["table"])

    def test_ac_23_a_rerun_after_failures_updates_what_was_written_and_adds_the_rest(self):
        first = self.plan()
        written = self.store(first)[:2]
        second = self.plan(written)
        self.assertEqual(second["counts"], {"new": 3, "update": 2, "edited": 0, "blocked": 0})
        report = plan_copy.readback(second, self.store(second)[:4])
        self.assertEqual([row["result"] for row in report["rows"]],
                         ["updated", "updated", "created", "created", "failed"])
        self.assertFalse(report["ok"])
        self.assertEqual(sorted(report["counts"]), ["blocked", "created", "failed", "updated"])

    def test_ac_23_the_plan_never_holds_a_delete_or_move(self):
        planned = self.plan([{"id": "7", "title": "Gone", "first_line": "x"}])
        self.assertEqual({page["action"] for page in planned["pages"]}, {"new"})
        self.assertNotIn("Gone", json.dumps(planned))

    def test_ac_20_the_zip_holds_only_the_pages_with_safe_names(self):
        outside = os.path.join(self.tmp, "secret.md")
        with open(outside, "w", encoding="utf-8") as handle:
            handle.write("# Secret\n")
        os.symlink(outside, os.path.join(self.root, "docs", "modules", "members", "link.md"))
        os.symlink(self.tmp, os.path.join(self.root, "docs", "modules", "members", "away"))
        out = os.path.join(self.tmp, "pages.zip")
        result = plan_copy.write_zip(self.root, REPO, DATE, COMMIT, out)
        with zipfile.ZipFile(out) as archive:
            names = archive.namelist()
            body = archive.read("returns/index/summary.md").decode("utf-8")
        self.assertEqual(names, ["members.md", "members/index/summary.md", "returns.md",
                                 "returns/features/refund/business.md",
                                 "returns/index/summary.md"])
        self.assertEqual(result["entries"], names)
        self.assertTrue(body.startswith("Copied from the acme/shop repository, "
                                        "docs/modules/returns/index/summary.md, on 2026-11-01"))
        for name in names:
            self.assertFalse(name.startswith("/") or ".." in name.split("/"))
        self.assertIn("Keep the first line of each page", result["line"])
        first = read_bytes(out)
        plan_copy.write_zip(self.root, REPO, DATE, COMMIT, out)
        self.assertEqual(read_bytes(out), first)

    def test_ac_20_unsafe_names_are_refused(self):
        for path in ("/docs/modules/x.md", "docs/modules/../x.md", "other/x.md"):
            with self.assertRaises(plan_copy.UsageError):
                plan_copy.safe_name(path)

    def test_ac_19_no_docs_modules_folder_stops_before_any_page(self):
        with self.assertRaises(plan_copy.UsageError):
            plan_copy.plan(self.tmp, REPO, DATE, COMMIT)
        code, _, err = run_cli(["plan", "--root", self.tmp, "--repo", REPO, "--date", DATE,
                                "--commit", COMMIT])
        self.assertEqual(code, 2)
        self.assertIn("no docs/modules folder", err)

    def test_ac_17_readback_reports_created_updated_and_blocked(self):
        planned = self.plan([{"id": "9", "title": "returns: Returns", "first_line": "x"}])
        store = self.store(planned)
        store[0]["error"] = "refused"
        report = plan_copy.readback(planned, store)
        results = [row["result"] for row in report["rows"]]
        self.assertEqual(results, ["failed", "created", "created", "created", "blocked"])
        self.assertIn("| members | failed | https://w/0 |", report["table"])

    def test_cli_plan_zip_and_readback(self):
        code, out, _ = run_cli(["plan", "--root", self.root, "--repo", REPO, "--date", DATE,
                                "--commit", COMMIT, "--no-body", "--target", "Space"])
        self.assertEqual(code, 0)
        self.assertNotIn("body", json.loads(out)["pages"][0])
        code, out, _ = run_cli(["plan", "--root", self.root, "--repo", REPO, "--date", DATE,
                                "--commit", COMMIT])
        planned = json.loads(out)
        plan_path = self.write("plan.json", planned)
        read_path = self.write("read.json", self.store(planned) + ["skip"])
        code, out, _ = run_cli(["readback", "--plan", plan_path, "--read", read_path])
        self.assertEqual((code, json.loads(out)["ok"]), (0, True))
        code, _, _ = run_cli(["readback", "--plan", plan_path, "--read", self.write("r", [])])
        self.assertEqual(code, 1)
        existing = self.write("existing.json", self.store(planned))
        code, out, _ = run_cli(["plan", "--root", self.root, "--repo", REPO, "--date", DATE,
                                "--commit", COMMIT, "--existing", existing])
        self.assertEqual(json.loads(out)["counts"]["update"], 5)
        code, out, _ = run_cli(["zip", "--root", self.root, "--repo", REPO, "--date", DATE,
                                "--commit", COMMIT, "--out", os.path.join(self.tmp, "z.zip")])
        self.assertEqual(code, 0)

    def test_cli_bad_input_exits_2(self):
        bad = os.path.join(self.tmp, "bad.json")
        with open(bad, "w", encoding="utf-8") as handle:
            handle.write("{")
        base = ["--root", self.root, "--repo", REPO, "--date", DATE, "--commit", COMMIT]
        self.assertEqual(run_cli([])[0], 2)
        self.assertEqual(run_cli(["plan"] + base + ["--existing", bad])[0], 2)
        self.assertEqual(run_cli(["plan"] + base + ["--existing", self.write("o", {})])[0], 2)
        self.assertEqual(run_cli(["plan"] + base + ["--existing", bad + "x"])[0], 2)
        self.assertEqual(run_cli(["readback", "--plan", self.write("p", []), "--read", bad])[0], 2)
        self.assertEqual(run_cli(["readback", "--plan", self.write("p2", []),
                                  "--read", self.write("r2", [])])[0], 2)
        self.assertEqual(run_cli(["plan", "--root", self.root, "--repo", REPO, "--date", "x",
                                  "--commit", COMMIT])[0], 2)

    def test_hidden_symlinked_and_empty_modules_are_left_out(self):
        modules = os.path.join(self.root, "docs", "modules")
        os.makedirs(os.path.join(modules, ".hidden"))
        os.makedirs(os.path.join(modules, "empty"))
        with open(os.path.join(modules, "loose.md"), "w", encoding="utf-8") as handle:
            handle.write("# Loose\n")
        os.symlink(os.path.join(modules, "returns"), os.path.join(modules, "zlink"))
        modules_seen = {page["module"] for page in self.plan()["pages"]}
        self.assertEqual(modules_seen, {"members", "returns"})
        doc = os.path.join(modules, "members", "plain.md")
        with open(doc, "w", encoding="utf-8") as handle:
            handle.write("no heading\n")
        self.assertIn("members: plain", [page["title"] for page in self.plan()["pages"]])


if __name__ == "__main__":
    unittest.main()
