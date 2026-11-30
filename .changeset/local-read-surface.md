---
'paqad-ai': minor
---

Other local tools can now read paqad's status safely. The npm package ships a JSON Schema for the HUD snapshot, a change's `feature.json`, its `stage-evidence.jsonl` rows and its `cost.json` under `runtime/schemas/read-surface/`, each with a passing and a failing sample and the reader rules in `READER-RULES.md`. The schemas are generated from paqad's own writer schemas and CI fails when one is stale. `docs/extension-surface.md` declares these files and the committed team settings as a read-only surface, and documents `hud.band: false` as the supported way to hide only the band.
