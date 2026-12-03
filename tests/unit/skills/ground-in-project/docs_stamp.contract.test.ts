import { describeContract } from '../_helpers/contract.js';

describeContract({
  script: 'runtime/claude-plugin/skills/ground-in-project/scripts/docs_stamp.py',
  names: [
    'docs_stamp help',
    'docs_stamp invalid input',
    'docs_stamp fixture output',
    'docs_stamp idempotency',
    'docs_stamp dry run',
    'docs_stamp output size',
    'docs_stamp secrets',
  ],
  fixture: {
    args: ['parse'],
    stdin:
      'Copied from the acme/shop repository, docs/modules/returns/index/summary.md, on 2026-11-01 at version 1a2b3c4. Edit the docs in the repository, not here.\n\nShoppers send items back.\n',
    stdout:
      '{"found": true, "stamp": {"commit": "1a2b3c4", "date": "2026-11-01", "path": "docs/modules/returns/index/summary.md", "repo": "acme/shop"}}\n',
  },
  invalid: { args: ['--unknown-flag'], exit: 2 },
});
