---
'paqad-ai': minor
---

Another product can now ship paqad inside its own plugin. It writes one committed file, `.paqad/configs/bundle.yaml`, and paqad takes its display name, plugin id, marketplace, agent name prefix, framework link and managed version from it. With the file, messages, stage lines, entry files, generated agents and the band use the product's name; settings, ignore rules and hook matchers use its plugin and prefix; Codex hooks and the framework link point at the product's own copy; paqad stops updating itself and keeps the version the product pins. When paqad's own plugin or npm install finds the file, it shows one line pointing to the right plugin and stays out of the way.

The entry files now say "Checks are off: paqad missing" with the fix when the framework cannot be found, in every project, instead of carrying on quietly. When paqad is disabled the agent still acts as a normal assistant. Each CHANGELOG section and GitHub Release now starts with a `Release type: major|minor|patch` line.
