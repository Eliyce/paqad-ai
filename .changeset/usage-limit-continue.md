---
'paqad-ai': minor
---

A lane stopped by a usage limit now continues from where it stopped. On Claude Code, paqad records the stop (change, stage, time) from the `StopFailure` hook when the error is `rate_limit`, and the band shows "Paused by usage limit" with the stage and one action: say "continue paqad", or run `paqad-ai resume --continue`. The continue restarts only the interrupted stage on your working tree as it is, re-reads the frozen spec and plan, lists the files that differ from the previous stage's checkpoint, and never restores a file or runs a finished stage again. When Claude Code continues on its own after the reset, paqad takes the same path, and a second continue starts no second run. The snapshot gains the optional `usage_stop` field; the stop never holds conversation text.
