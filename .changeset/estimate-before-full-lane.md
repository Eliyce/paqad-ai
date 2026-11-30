---
'paqad-ai': minor
---

A full lane now shows what it will likely take before it starts. When its first stage begins, paqad works out a low-to-high range for time, tokens and money, per stage and in total, from this project's past full-lane changes (or paqad's own defaults when there are fewer than 5), and the band shows it as one dim line such as "Estimate: about 2 to 3 h · $4 to $7 · based on 12 past full-lane changes". It is written once to the change's new `estimate.json`, the snapshot gains an optional `estimate` field, and the change report shows the estimate beside the actual figures. `paqad-ai estimate "<description>" [--lane] [--json]` prints the same estimate without starting anything. The estimate never blocks, pauses or asks, never reads a transcript, and prices money with the same table as the cost record. On hosts with no stop hook, the next session start now spots a lane whose session is gone and offers the same one-step continue.
