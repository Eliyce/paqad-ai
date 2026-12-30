---
'paqad-ai': minor
---

When you press Esc while a stage runs in the main chat, paqad now records it and says `Interrupted` with the stage name, in the band, in `paqad-ai status` and at the next session start. Say `continue paqad` or press `Resume` to restart only that stage on your files as they are; any other prompt clears the word. This needs Claude Code 2.1.335 or later with the paqad plugin. A stage that runs in a background agent keeps showing as running after Esc.

The `Resume` button and the stop message now show only when the stop is the line the band draws, for a usage limit too. A question, a pending decision or a running subagent shows its own words.

In our test on Codex CLI 0.180.0-alpha.5.1, Codex asked to trust paqad's hooks again after every paqad release, also when no hook changed. An earlier note said it asks only when a hook changes; the router, the plugin README and the release line now say it right. The router also names the helper tools newer Codex versions have, so paqad agents are resumed and waited for with tools that exist.
