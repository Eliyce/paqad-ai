#!/usr/bin/env python3
"""Unit tests for skills/product-discovery/scripts/check_record.py.

Standard library only (Python 3.9+). No network. Writes only under a temporary folder.
Covers the AC-15 resume signal (a required block missing, present, or present-but-stale), the
missing-run and unknown-step guards, the CLI (--path and exit codes), and a sync guard proving
check_record reuses record.REQUIRED / record.present so the two files can never drift (RULE-11).
"""

import contextlib
import io
import json
import os
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
REPO_ROOT = os.path.dirname(os.path.dirname(HERE))
SHARED_SCRIPTS = os.path.join(REPO_ROOT, "shared", "scripts")
RECORD_SCRIPTS = os.path.join(REPO_ROOT, "shared", "scripts")
for entry in (SHARED_SCRIPTS, RECORD_SCRIPTS):
    if entry not in sys.path:
        sys.path.insert(0, entry)

import check_record  # noqa: E402
import record  # noqa: E402


class CheckRecordTestCase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.addCleanup(self._cleanup)
        self.path = os.path.join(self.tmp, "record.json")

    def _cleanup(self):
        import shutil
        shutil.rmtree(self.tmp, ignore_errors=True)

    def _fresh(self):
        return record.new_record(run_id="DR-20261005-7K2Q", mode="build")

    @staticmethod
    def _codes(issues):
        return [issue["code"] for issue in issues]

    # Non-empty content for each required block, so a step can be made to pass.
    CONTENT = {
        "setup": {"tracker_kind": "jira", "can_create": True},
        "idea": {"goal": "cut refund time"},
        "today": [{"area": "returns", "source_path": "x"}],
        "playback": {"recommendation": "ship a smaller first step"},
        "decisions": [{"id": "D1", "choice": "manual review"}],
        "outcome": {"summary": "agreed"},
        "ticket_set_ref": {"digest": "abc"},
        "readiness": {"verdict": "ready"},
        "posted": {"issues": [{"key": "PROJ-1"}], "read_back": {"PROJ-1": "ok"}},
    }


class ResumeSignalTest(CheckRecordTestCase):
    def test_every_step_starts_missing_then_passes_when_filled(self):
        for step, blocks in record.REQUIRED.items():
            rec = self._fresh()
            # Empty each required block (a fresh record seeds every one empty, posted included), so
            # every one is flagged MISSING.
            for block in blocks:
                rec[block] = {}
            missing = check_record.check(rec, step=step)
            self.assertEqual(
                self._codes(missing), ["MISSING"] * len(blocks),
                "step {0} should flag {1} missing block(s)".format(step, len(blocks)))
            # Fill the step's required blocks: the check then passes with no issues.
            for block in blocks:
                rec[block] = self.CONTENT[block]
            self.assertEqual(check_record.check(rec, step=step), [])

    def test_present_but_stale_block_is_flagged_stale(self):
        # The AC-15 resume signal: a block that holds content but sits in the stale list is not
        # satisfied, so a resumed run knows it still has to be redone.
        step = 2  # requires today
        rec = self._fresh()
        rec["today"] = self.CONTENT["today"]
        self.assertEqual(check_record.check(rec, step=step), [])
        rec["stale"] = ["today"]
        issues = check_record.check(rec, step=step)
        self.assertEqual(self._codes(issues), ["STALE"])
        self.assertIn("today", issues[0]["path"])

    def test_partly_filled_step_flags_only_the_empty_block(self):
        # Step 4 requires both decisions and outcome; fill one, the other stays MISSING.
        rec = self._fresh()
        rec["decisions"] = self.CONTENT["decisions"]
        issues = check_record.check(rec, step=4)
        self.assertEqual(self._codes(issues), ["MISSING"])
        self.assertIn("outcome", issues[0]["path"])


class GuardTest(CheckRecordTestCase):
    def test_missing_run_block_reported(self):
        issues = check_record.check({"setup": {"x": 1}}, step=0)
        self.assertEqual(self._codes(issues), ["RECORD"])
        self.assertIn("run", issues[0]["path"])

    def test_unknown_step_reported(self):
        rec = self._fresh()
        issues = check_record.check(rec, step=99)
        self.assertEqual(self._codes(issues), ["STEP"])
        self.assertIn("99", issues[0]["message"])

    def test_step_defaults_to_run_step(self):
        rec = self._fresh()  # run.step is 0, which requires setup
        issues = check_record.check(rec)
        self.assertEqual(self._codes(issues), ["MISSING"])
        self.assertIn("setup", issues[0]["path"])


class SyncGuardTest(CheckRecordTestCase):
    def test_required_map_is_the_one_in_record(self):
        # The refactor removed check_record's own copies; it must reuse record's canonical ones
        # so the required-blocks map and present() can never silently drift (RULE-11).
        self.assertIs(check_record.REQUIRED, record.REQUIRED)
        self.assertIs(check_record.present, record.present)


class CliTest(CheckRecordTestCase):
    def _run(self, argv):
        buffer = io.StringIO()
        with contextlib.redirect_stdout(buffer):
            code = check_record.main(argv)
        return code, buffer.getvalue()

    def test_cli_exit_1_and_issue_when_required_block_missing(self):
        record.write(self.path, self._fresh())  # step 0, setup empty
        code, out = self._run(["--path", self.path])
        self.assertEqual(code, 1)
        payload = json.loads(out)
        self.assertFalse(payload["ok"])
        self.assertEqual(payload["issues"][0]["code"], "MISSING")

    def test_cli_exit_0_when_required_block_present(self):
        rec = self._fresh()
        rec["setup"] = self.CONTENT["setup"]
        record.write(self.path, rec)
        code, out = self._run(["--path", self.path, "--step", "0"])
        self.assertEqual(code, 0)
        payload = json.loads(out)
        self.assertTrue(payload["ok"])
        self.assertEqual(payload["issues"], [])


class ModeAwareCheckTest(CheckRecordTestCase):
    """check_record consults MODE_REQUIRED in the existing-work modes (keyed off run.mode) and
    REQUIRED in build mode, via record.required_for (single source, RULE-11)."""

    def test_refine_mode_flags_the_step_block_missing_then_passes(self):
        rec = record.new_record(mode="refine")  # step 0 requires existing
        issues = check_record.check(rec)
        self.assertEqual(self._codes(issues), ["MISSING"])
        self.assertIn("existing", issues[0]["path"])
        rec["existing"] = [{"key": "PROJ-1"}]
        self.assertEqual(check_record.check(rec), [])
        # Step 1 requires changes.
        rec["run"]["step"] = 1
        self.assertEqual(self._codes(check_record.check(rec)), ["MISSING"])
        self.assertIn("changes", check_record.check(rec)[0]["path"])

    def test_size_and_plan_modes_gate_their_block(self):
        size_rec = record.new_record(mode="size")
        self.assertIn("sizing", check_record.check(size_rec)[0]["path"])
        plan_rec = record.new_record(mode="plan")
        self.assertIn("sprint_plan", check_record.check(plan_rec)[0]["path"])

    def test_refine_mode_present_but_stale_block_is_flagged(self):
        rec = record.new_record(mode="refine")
        rec["existing"] = [{"key": "PROJ-1"}]
        self.assertEqual(check_record.check(rec), [])
        rec["stale"] = ["existing"]
        issues = check_record.check(rec)
        self.assertEqual(self._codes(issues), ["STALE"])

    def test_mode_required_is_imported_from_record(self):
        self.assertIs(check_record.MODE_REQUIRED, record.MODE_REQUIRED)



class TicketKeyScanTest(unittest.TestCase):
    def _record(self, scan=None):
        rec = record.new_record(run_id="DR-20261005-7K2Q", mode="build")
        rec["setup"] = {"tracker_kind": "jira", "can_create": True}
        if scan is not None:
            rec["setup"]["ticket_key_scan"] = scan
        return rec

    def test_ac27_a_scan_with_counts_only_passes(self):
        """@obligation AC-27"""
        scan = {"lines_read": 12, "jira_prefixes": [{"prefix": "ABC", "count": 5}],
                "github_refs": 2}
        self.assertEqual(check_record.check(self._record(scan), step=0), [])

    def test_ac27_a_scan_carrying_examples_or_text_is_refused(self):
        """@obligation AC-27"""
        bad = [
            {"lines_read": 1, "jira_prefixes": [{"prefix": "ABC", "count": 1,
                                                 "examples": ["ABC-1"]}], "github_refs": 0},
            {"lines_read": 1, "jira_prefixes": [], "github_refs": 0,
             "branches": ["feature/abc-1"]},
            {"lines_read": 1, "jira_prefixes": [], "github_refs": 0, "commits": ["ABC-1 fix"]},
            {"lines_read": "1", "jira_prefixes": [], "github_refs": 0},
            {"lines_read": 1, "jira_prefixes": "ABC", "github_refs": 0},
            {"lines_read": 1, "jira_prefixes": [{"prefix": "ABC", "count": True}],
             "github_refs": 0},
            {"lines_read": 1, "jira_prefixes": [["ABC", 1]], "github_refs": -1},
            ["not", "a", "scan"],
        ]
        for scan in bad:
            issues = check_record.check(self._record(scan), step=0)
            self.assertEqual([issue["code"] for issue in issues], ["SCAN"], scan)
            self.assertIn("never examples, branch names or commit text", issues[0]["message"])

    def test_ac27_the_scan_output_passes_once_its_examples_are_dropped(self):
        """@obligation AC-27"""
        import find_ticket_keys
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            find_ticket_keys.main([], io.StringIO("feature/abc-1\nABC-2 x\nABC-3 y\n"))
        scan = json.loads(out.getvalue())
        self.assertEqual([issue["code"] for issue in check_record.check(self._record(scan), step=0)],
                         ["SCAN"])
        for entry in scan["jira_prefixes"]:
            entry.pop("examples")
        self.assertEqual(check_record.check(self._record(scan), step=0), [])

    def test_ac27_the_skill_and_reference_say_to_drop_examples_before_recording(self):
        """@obligation AC-27"""
        folder = os.path.join(REPO_ROOT, "skills", "get-connected")
        with open(os.path.join(folder, "SKILL.md"), "r", encoding="utf-8") as handle:
            skill = " ".join(handle.read().split())
        with open(os.path.join(folder, "references", "connect-tracker.md"), "r",
                  encoding="utf-8") as handle:
            tracker = " ".join(handle.read().split())
        self.assertIn("Drop each prefix's `examples` list before recording", skill)
        self.assertIn("Record only the counts in `setup.ticket_key_scan`, never the example keys.",
                      skill)
        self.assertIn("Drop the script's `examples` list before recording", tracker)
        self.assertIn("Either way, record only the counts in `setup.ticket_key_scan`", tracker)

    def test_ac40_a_record_without_the_new_setup_fields_still_passes(self):
        """@obligation AC-40"""
        self.assertEqual(check_record.check(self._record(), step=0), [])
        rec = self._record()
        rec["setup"] = "not a block"
        self.assertEqual(check_record.scan_issues(rec), [])


class ComparisonTest(unittest.TestCase):
    def _record(self, *marks):
        rec = record.new_record(run_id="DR-20261005-7K2Q", mode="build")
        rec["setup"] = {"tracker_kind": "jira", "can_create": True}
        rec["today"] = [{"area": "a{0}".format(i), "comparison": mark}
                        for i, mark in enumerate(marks)]
        return rec

    def test_ac40_the_four_marks_pass(self):
        """@obligation AC-40"""
        rec = self._record("agree", "tickets_only", "repository_only", "differ")
        self.assertEqual(check_record.check(rec, step=0), [])
        self.assertEqual(record.COMPARISON_VALUES,
                         ("agree", "tickets_only", "repository_only", "differ"))

    def test_ac40_any_other_mark_fails_naming_the_entry(self):
        """@obligation AC-40"""
        issues = check_record.check(self._record("agree", "same", None), step=0)
        self.assertEqual([issue["path"] for issue in issues],
                         ["today[1] -> comparison", "today[2] -> comparison"])
        self.assertEqual({issue["code"] for issue in issues}, {"COMPARISON"})

    def test_ac40_an_older_record_without_comparison_still_passes(self):
        """@obligation AC-40"""
        rec = self._record()
        rec["today"] = [{"area": "returns", "source_path": "x"}, "not an entry"]
        self.assertEqual(check_record.check(rec, step=0), [])
        rec["today"] = "not a list"
        self.assertEqual(check_record.comparison_issues(rec), [])


class SystemLinksTest(unittest.TestCase):
    """Issue #930 AC-16: the system fields are optional and hold clean links only."""

    def _record(self, **setup):
        rec = record.new_record(run_id="DR-20261005-7K2Q", mode="build")
        rec["setup"] = dict({"tracker_kind": "jira", "can_create": True}, **setup)
        return rec

    def test_ac_16_an_old_record_without_the_system_fields_passes(self):
        self.assertEqual(check_record.check(self._record(), step=0), [])
        rec = self._record()
        rec["setup"] = "not a block"
        self.assertEqual(check_record.system_issues(rec), [])

    def test_ac_16_a_new_record_with_the_system_fields_passes(self):
        rec = self._record(
            system="B2BG", project_key="B2BG", project_keys=["B2BO"], project_key_source="system",
            system_links={"jira": ["https://acme.atlassian.net/jira/software/projects/B2BG/boards/12"],
                          "confluence": ["https://acme.atlassian.net/wiki/spaces/B2BG"]},
            doc_reads={"pages_opened": 3})
        self.assertEqual(check_record.check(rec, step=0), [])

    def test_ac_24_links_with_a_query_secret_or_unknown_kind_are_refused(self):
        for links in (
            {"google-drive": ["https://drive.google.com/drive/folders/a?usp=sharing"]},
            {"confluence": ["https://acme.atlassian.net/wiki/spaces/B2BG#top"]},
            {"confluence": ["https://bob:pw@acme.atlassian.net/wiki"]},
            {"confluence": ["http://acme.atlassian.net/wiki"]},
            {"notion": ["https://notion.so/x"]},
            {"jira": "https://acme.atlassian.net/browse/B2BG-1"},
            {"jira": [{"url": "https://acme.atlassian.net/browse/B2BG-1"}]},
            ["https://acme.atlassian.net/wiki"],
        ):
            issues = check_record.check(self._record(system_links=links), step=0)
            self.assertEqual([(i["code"], i["path"]) for i in issues],
                             [("SYSTEM", "setup -> system_links")], links)

    def test_ac_24_location_query_parameters_pass_and_match_systems_py(self):
        rec = self._record(system_links={
            "confluence": ["https://acme.atlassian.net/wiki/pages/viewpage.action?pageId=123"],
            "sharepoint": ["https://acme.sharepoint.com/sites/x/Forms/AllItems.aspx?id=%2Fsites%2Fx"]})
        self.assertEqual(check_record.check(rec, step=0), [])
        for url in ("https://acme.atlassian.net/wiki/x?pageId=1&token=t",
                    "https://acme.atlassian.net/wiki/x?"):
            issues = check_record.check(self._record(system_links={"confluence": [url]}), step=0)
            self.assertEqual(len(issues), 1, url)
        import systems
        self.assertEqual(check_record.LOCATION_PARAMS, systems.LOCATION_PARAMS)

    def test_ac_16_project_keys_must_be_a_list_of_keys(self):
        for keys in ("B2BO", [""], [7]):
            issues = check_record.check(self._record(project_keys=keys), step=0)
            self.assertEqual([i["path"] for i in issues], ["setup -> project_keys"], keys)


if __name__ == "__main__":
    unittest.main()
