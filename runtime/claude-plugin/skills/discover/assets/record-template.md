# Discovery record template

The record is one JSON object per run, the plugin's only memory. Create it once from this template
and write it to a file where the host can create files, silently: it is never offered or named to
the user; it is given as a resume file only when the user asks to stop and come back later. Every
write names the revision it expects; a write against an older revision is refused. The record
never holds credentials, connector tokens or personal data the run does not need.

Each block below shows its fields. A block is empty until the step that owns it fills it.

```json
{
  "run": {
    "run_id": "DR-20261005-7K2Q",
    "revision": 0,
    "step": 0,
    "updated_at": "<ISO 8601 timestamp>",
    "mode": "build"
  },
  "setup": {
    "repository": "",
    "repository_state": "",
    "evidence_level": "",
    "grounding_sources": ["repository"],
    "system": "B2BG",
    "system_links": { "jira": ["https://acme.atlassian.net/jira/software/projects/ABC/boards/12"], "confluence": ["https://acme.atlassian.net/wiki/spaces/ABC"] },
    "doc_reads": { "pages_opened": 0 },
    "tracker_readable": false,
    "tracker_reads": { "results_looked_at": 0, "issues_opened": 0 },
    "tracker_kind": "jira",
    "project_key": "ABC",
    "project_keys": [],
    "project_key_source": "repository",
    "ticket_key_scan": { "lines_read": 0, "jira_prefixes": [{ "prefix": "ABC", "count": 0 }], "github_refs": 0 },
    "epic_type": "Epic",
    "story_type": "Story",
    "issue_types": [],
    "required_fields": {},
    "link_types": [],
    "size_field_id": null,
    "sprint_field_id": null,
    "can_create": false,
    "run_label": "dr-20261005-7k2q"
  },
  "idea": {
    "goal": "",
    "who_benefits": "",
    "success": "",
    "constraints": ""
  },
  "glossary": [
    { "user_term": "", "project_term": "", "term_source": "docs" }
  ],
  "today": [
    { "area": "", "source_path": "", "evidence_level": "project-docs", "section_status": { "roles": "real", "rules": "template" } },
    { "area": "", "source_path": "", "evidence_level": "code-only", "section_status": { "summary": "missing" }, "code_suggests": "", "code_source_path": "" },
    { "area": "", "evidence_level": "tracker-only", "tickets_say": "", "ticket_keys": [] },
    { "area": "", "evidence_level": "copied-docs", "doc_title": "", "doc_url": "" },
    { "area": "", "source_path": "", "evidence_level": "project-docs", "tickets_say": "", "ticket_keys": [], "comparison": "differ" }
  ],
  "playback": {
    "goal_first_playback": "",
    "lenses": [],
    "options": [],
    "smaller_first_step": "",
    "recommendation": ""
  },
  "decisions": [
    { "id": "", "question": "", "choice": "", "by": "", "why": "" },
    { "id": "", "question": "Where should these tickets go?", "choice": "", "by": "", "why": "", "epic_choice": [ { "mode": "new" }, { "mode": "existing", "key": "ABC-7", "title": "" } ] }
  ],
  "assumptions": [
    { "id": "", "question": "", "default": "", "why": "" }
  ],
  "outcome": {
    "type": "build",
    "reason": "",
    "next_action": ""
  },
  "ticket_set_ref": {
    "path": "",
    "digest": "",
    "revision": 0
  },
  "readiness": {
    "status": "open",
    "checks": [],
    "reviewer": "",
    "notes": ""
  },
  "posted": {
    "issues": [
      { "ref": "", "issue_key": "", "status": "created" },
      { "ref": "E2", "issue_key": "ABC-7", "status": "not changed" }
    ],
    "read_back": {}
  },
  "existing": [
    { "key": "", "last_updated": "" }
  ],
  "changes": {
    "ticket_key": "",
    "changes": [],
    "new_children": []
  },
  "sizing": {
    "suggestion": {}
  },
  "sprint_plan": {
    "sprint": "",
    "goal": "",
    "chosen": []
  }
}
```

## Field notes

- run.run_id follows the pattern DR-YYYYMMDD-XXXX. run.revision starts at 0 and rises by one on
  every change. run.step is the current journey step, 0 to 6. run.mode defaults to build.
- setup comes from the step 0 tracker and project discovery (PUB-1). run_label is the run id in
  lowercase.
- setup.repository is the chosen repository's name as the tool or attachment shows it (empty when
  none is shown), and setup.repository_state is ready, partly-ready, or connector-unreadable when a
  repository connector is on but offers no list or read action (the run then goes on tracker only). setup.evidence_level is the
  level the repository was read at, one of project-docs, docs-and-code or code-only
  (references/evidence-levels.md); project-docs maps to the ready state, docs-and-code to
  partly-ready, and code-only to a repository with reachable code but no paqad docs. get-connected
  sets all three at step 0, or the first docs-reading step sets them in a refine or size run; a
  switch the user asks for patches them. Setup sits outside the go-back chain, so they survive going
  back. None holds credentials (REC-6).
- setup.grounding_sources lists the readable sources in reading order: ["repository", "tracker"],
  ["repository"], ["tracker"] or []. A record without it is read as ["repository"].
  setup.tracker_readable is true or false and sits beside the write check can_create. With no
  readable repository setup.evidence_level is tracker-only. setup.tracker_reads notes how many
  search results were looked at and how many issues were opened in the whole run.
- setup.project_key_source is repository when the person took the project recommended from the
  branch names and commit subjects at step 0, and asked when they named it or chose a different
  one. setup.ticket_key_scan holds counts only: lines_read, each Jira prefix with its count, and
  github_refs. It never holds examples, branch names or commit text; check_record.py refuses a
  scan that does. Both are left out when no repository was read. A record without them is valid.
- setup.system is the system name as written in the Systems list, and setup.system_links its
  links by kind (jira, confluence, sharepoint, google-drive, github), each an https link with no
  fragment and no query parameter but id, RootFolder, pageId or spaceKey; check_record.py refuses
  anything else. setup.project_key is the first
  Jira project of the system and setup.project_keys the others; setup.project_key_source is system
  when they came from the list. setup.doc_reads notes how many doc pages were opened in the run.
  With no readable repository and copied pages found, setup.evidence_level is copied-docs and
  setup.grounding_sources starts with copied-docs. All are optional: a record without them is valid.
- idea is the step 1 output. glossary pairs the user's term with the project's term (GRD-6).
  term_source says where the other term came from, docs or tickets; a pair without it is read as
  from the docs.
- today lists each related area, its source path, its evidence_level and per section whether it is
  real or template (GRD-4). The per-entry evidence_level (project-docs, docs-and-code or code-only)
  is the provenance of that entry, so a code-only or docs-and-code line keeps its level into playback
  and tickets. playback is the step 3 output; its outcome type is one of build, experiment, already
  exists, process change, defer or stop (CON-8).
- An entry for an area the documents do not cover may add code_suggests, one plain line that itself
  contains "the code suggests", and code_source_path, the code folder it came from (GRD-11); its
  evidence_level is code-only or docs-and-code. source_path then names where the area was found
  (docs/modules/<area>/ when the folder exists, otherwise the modules list or the code folder). Both
  code fields are left out when the code was not checked.
- An entry may add tickets_say, one line in the plugin's own words that itself contains "the
  tickets say", and ticket_keys, the list of issue keys it rests on (GRD-18). The line never copies
  a description word for word and never holds a person's name, a contact detail, a link or a
  secret-looking value. A tracker-only entry has evidence_level tracker-only and no source_path.
  An entry from a doc page adds doc_title and doc_url; one from copied pages has evidence_level
  copied-docs.
  When the repository and the tickets disagree, the entry adds disagreement, the one-line finding
  that names the issue key and ends "I'm going with the code and docs." When both the repository
  and the tickets were read, comparison marks the entry agree, tickets_only, repository_only or
  differ; it is left out otherwise, and check_record.py refuses any other value. In a run held in another
  language these values keep their English label, keys and level ids.
- decisions records each settled choice with who decided and why. The decision that answers
  "Where should these tickets go?" adds epic_choice, a list with one choice per planned epic in
  epic order: mode "new", or mode "existing" with the key and the title as read
  (PUB-9). It sits inside the go-back chain, so it survives a redraft and a change to it marks
  the ticket set, the readiness and the posting stale. assumptions holds accepted
  defaults, each labelled an assumption.
- ticket_set_ref.digest is the sha256 of the canonical ticket set with the digest field excluded.
  Each approval is bound to that digest and any later edit voids it.
- readiness.status is passed or open. posted.issues status is one of created, uncertain or not
  applied, or not changed for an existing epic, which is never counted as created; posted.read_back is an object keyed by issue reference. A fresh record seeds posted as an
  empty object and step 6 is not satisfied until a real posting fills it, so an untouched record is
  never read as already posted.
- existing, changes, sizing and sprint_plan are the existing-work blocks (refine, size and plan
  modes). They are empty in a fresh build-mode record and only required in their own mode. The
  shapes above mirror what record.py seeds.
