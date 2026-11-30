---
'paqad-ai': minor
---

A local tool can now find paqad's read-surface schemas without knowing where the package is installed: `paqad-ai/schemas/<name>.schema.json` resolves to the shipped JSON Schema. The existing `paqad-ai`, `paqad-ai/cli` and `paqad-ai/rule-scripts` exports are unchanged. The release can also keep paqad's entry in a separate marketplace repo up to date; it stays off until a maintainer sets the repository variable, and existing installs are unaffected.
