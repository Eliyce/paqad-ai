import { describeContract } from '../_helpers/contract.js';

describeContract({
  script: 'runtime/claude-plugin/skills/get-connected/scripts/systems.py',
  names: [
    'systems help',
    'systems invalid input',
    'systems fixture output',
    'systems idempotency',
    'systems dry run',
    'systems output size',
    'systems secrets',
  ],
  fixture: {
    args: [
      'match',
      '--setting-file',
      'setting.json',
      '--repository',
      'git@github.com:Acme/shop.git',
      '--connected',
      'github',
    ],
    files: {
      'setting.json':
        '{"Shop": ["https://github.com/acme/shop", "https://acme.atlassian.net/browse/SUB-1", "ftp://x"]}',
    },
    stdout:
      '{"by_project": [], "by_repository": ["Shop"], "matched": ["Shop"], "names": ["Shop"], "result": "one", "sentences": ["I can\'t read the Jira links for Shop because no Jira connector is switched on. Switch it on and I\'ll include them."], "setup": {"project_key": "SUB", "project_key_source": "system", "project_keys": [], "system": "Shop", "system_links": {"github": ["https://github.com/acme/shop"], "jira": ["https://acme.atlassian.net/browse/SUB-1"]}}, "skipped": [{"entry": "ftp://x", "reason": "not an https link", "system": "Shop"}]}\n',
  },
  invalid: { args: ['--unknown-flag'], exit: 2 },
});
