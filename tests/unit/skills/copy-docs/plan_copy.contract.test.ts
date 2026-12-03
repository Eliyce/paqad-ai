import { describeContract } from '../_helpers/contract.js';

describeContract({
  script: 'runtime/claude-plugin/skills/copy-docs/scripts/plan_copy.py',
  names: [
    'plan_copy help',
    'plan_copy invalid input',
    'plan_copy fixture output',
    'plan_copy idempotency',
    'plan_copy dry run',
    'plan_copy output size',
    'plan_copy secrets',
  ],
  fixture: {
    args: [
      'plan',
      '--root',
      '.',
      '--repo',
      'acme/shop',
      '--date',
      '2026-11-01',
      '--commit',
      '1a2b3c4',
      '--no-body',
      '--target',
      'Space SHOP',
    ],
    files: {
      'docs/modules/returns/index/summary.md': '# Returns\n\nShoppers send items back.\n',
      'docs/modules/members/index/summary.md': '# Overview\n\nMembers hold an account.\n',
    },
    stdout:
      '{"commit": "1a2b3c4", "counts": {"blocked": 0, "edited": 0, "new": 4, "update": 0}, "date": "2026-11-01", "pages": [{"action": "new", "module": "members", "parent_path": null, "path": "docs/modules/members", "stamp": "Copied from the acme/shop repository, docs/modules/members, on 2026-11-01 at version 1a2b3c4. Edit the docs in the repository, not here.", "title": "members"}, {"action": "new", "module": "members", "parent_path": "docs/modules/members", "path": "docs/modules/members/index/summary.md", "stamp": "Copied from the acme/shop repository, docs/modules/members/index/summary.md, on 2026-11-01 at version 1a2b3c4. Edit the docs in the repository, not here.", "title": "members: Overview"}, {"action": "new", "module": "returns", "parent_path": null, "path": "docs/modules/returns", "stamp": "Copied from the acme/shop repository, docs/modules/returns, on 2026-11-01 at version 1a2b3c4. Edit the docs in the repository, not here.", "title": "returns"}, {"action": "new", "module": "returns", "parent_path": "docs/modules/returns", "path": "docs/modules/returns/index/summary.md", "stamp": "Copied from the acme/shop repository, docs/modules/returns/index/summary.md, on 2026-11-01 at version 1a2b3c4. Edit the docs in the repository, not here.", "title": "returns: Returns"}], "repo": "acme/shop", "table": "Target: Space SHOP\\n\\n| Module | Page title | Action |\\n|---|---|---|\\n| members | members | new |\\n| members | members: Overview | new |\\n| returns | returns | new |\\n| returns | returns: Returns | new |", "target": "Space SHOP"}\n',
  },
  invalid: { args: ['--unknown-flag'], exit: 2 },
});
