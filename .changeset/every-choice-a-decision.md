---
'paqad-ai': minor
---

Every real choice in a change now becomes a rated decision before the spec is frozen.

- A spec now needs a source for every choice: a decision, the exact words of the request, or a project rule. It also needs a search for choices that were left out. This applies to a spec that is already in progress: it cannot freeze until both are there. The freeze names each missing line and each command to run. A spec that is already frozen stays frozen.
- `plan compile` accepts only decision ids in `decisions`, and prints the command that creates a decision for each sentence it refuses. Old plans still open.
- With auto on, a question is rated, improved, rated again and checked before it reaches you. You are asked only what auto may not take, with the reason.
- The star rating has two new points: privacy of users and privacy of the business. Older ratings still open and keep their stars.
- The Ledger shows every choice of the change in four groups: not recorded, being rated, waiting for you and decided. The band on Claude Code Desktop shows the count, and says it waits for your answer only when a question really waits for you. `/paqad decisions` and the terminal list show the same groups.
