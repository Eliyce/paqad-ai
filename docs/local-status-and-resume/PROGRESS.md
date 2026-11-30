# Local status, resume and housekeeping: progress

The one place that says how far the work in [`REQUIREMENTS.md`](REQUIREMENTS.md) has got. Update it in the same pull request as the work it describes. The next slice to build is the first row, in delivery order, whose status is not **Done** and whose dependencies are all **Done**; [`prompts/build-next.md`](prompts/build-next.md) picks it for you.

**Last updated:** 30 November 2026 (all slices S0 to S7 built on `feat/local-status-and-resume`; pull request open).

## Status words

- **Not started**: no code yet.
- **In progress**: a branch or pull request exists; link it.
- **Done**: merged to `main`, every "Done when" line of the slice met, evidence linked.
- **Blocked**: waiting on an unknown or an owner ruling; say which.

## Slices

| Slice | What it delivers | Requirements | Depends on | Status | Pull request | Evidence |
| --- | --- | --- | --- | --- | --- | --- |
| S0 | Answers to the four unknowns | U-1 to U-4 | none | In progress | [pull request](https://github.com/Eliyce/paqad-ai/pull/929) | Unknowns table below; U-4 measured on this repository |
| S1 | Read surface: schemas, samples, declaration, reader rules; readable settings | RS-1 to RS-7, RS-9, CFG-1, CFG-2 | none | In progress | [pull request](https://github.com/Eliyce/paqad-ai/pull/929) | b679fb2a; `tests/unit/read-surface/schemas.test.ts`, `tarball.test.ts`, `tests/unit/core/team-config-registry.test.ts`, `framework-config.test.ts`; schemas and pass/fail samples in `runtime/schemas/read-surface/` |
| S2 | Heartbeat with process and boot id, written while the band is hidden | HB-1 to HB-6 | S1 | In progress | [pull request](https://github.com/Eliyce/paqad-ai/pull/929) | 02e66286; `tests/integration/heartbeat-liveness.test.ts`, `tests/unit/health/heartbeat-liveness.test.ts`, `heartbeat-files.test.ts`, `checker-hud-attached.test.ts`, `tests/unit/runtime/hud-heartbeat.test.ts`, `hud-heartbeat-race.test.ts`, `tests/unit/hooks/session-start-heartbeat.test.ts` |
| S3 | Housekeeping and `paqad-ai prune` | HK-1 to HK-5 | S2 | In progress | [pull request](https://github.com/Eliyce/paqad-ai/pull/929) | 8cfac60f; `tests/unit/feature-evidence/housekeeping.test.ts`, `abandon.test.ts`, `tests/unit/cli/prune.test.ts` |
| S4 | Stage checkpoints in local refs | RES-1 to RES-3, RES-7, RES-8 | S1 | In progress | [pull request](https://github.com/Eliyce/paqad-ai/pull/929) | 2f38525e; `tests/integration/checkpoint.test.ts`, `tests/unit/health/checkpoint-refs-check.test.ts` |
| S5 | Continue after a usage limit | RES-4 to RES-6 | S4, U-1, U-2 | In progress | [pull request](https://github.com/Eliyce/paqad-ai/pull/929) | 6ef9435f; `tests/integration/usage-limit-continue.test.ts`, `tests/unit/runtime/usage-limit-stop.test.ts`, `tests/unit/cli/resume.test.ts`, `tests/unit/adapters/shared/native-hook-config.test.ts` |
| S6 | Estimate before a full lane and `paqad-ai estimate` | EST-1 to EST-8 | S1 | In progress | [pull request](https://github.com/Eliyce/paqad-ai/pull/929) | b5f5bb73; `tests/unit/cost/estimate.test.ts`, `change-cost.test.ts`, `tests/unit/cli/estimate.test.ts`, `tests/unit/plugin/mod/estimate-band.test.ts` |
| S7 | Schema export and marketplace target (SHOULD) | RS-8, MKT-1 to MKT-4 | S1 | In progress | [pull request](https://github.com/Eliyce/paqad-ai/pull/929) | 84ee06d0; `tests/unit/read-surface/schema-export.test.ts`, `tests/unit/scripts/marketplace-entry.test.ts`, `tests/unit/ci/release-sync-marketplace.test.ts`, `release-workflow.test.ts` |

## Unknowns

| ID | Question | Status | Answer and source |
| --- | --- | --- | --- |
| U-1 | How a usage-limit stop shows itself, and whether the reset time is available | Answered | Claude Code fires `StopFailure` (not `Stop`) on an API error, with `error` (`rate_limit`, ...), `error_details` and `last_assistant_message`; it cannot block. No hook payload carries a reset time; it is machine-readable only in the status-line input `rate_limits.five_hour.resets_at` / `rate_limits.seven_day.resets_at` (Unix seconds, subscribers). Codex documents no usage-limit hook. Sources: code.claude.com/docs/en/hooks.md, code.claude.com/docs/en/statusline.md, learn.chatgpt.com/docs/hooks. |
| U-2 | What can continue a lane at the reset time without a person | Answered | Claude Code's own claude.ai auto-resume, seen through Notification matchers `quota_auto_resume_fired`, `quota_auto_resume_stale`, `quota_auto_resume_disabled`. Headless `claude -p --resume` starts in Manual permission mode and `codex exec resume` is read-only, so paqad never spawns an unattended agent. Sources: code.claude.com/docs/en/hooks.md, headless.md, sessions.md; learn.chatgpt.com/docs/non-interactive-mode. |
| U-3 | How the heartbeat writer learns the agent's process id, and a boot id per platform | Answered | `CLAUDE_PID` in hook subprocesses (code.claude.com/docs/en/env-vars.md), else `process.ppid` walking past shell wrappers. Boot id: Linux `/proc/sys/kernel/random/boot_id`; macOS `sysctl -n kern.bootsessionuuid`; Windows derived from boot time (a miss only falls back to the age rule). `host_id` is a random id kept in `~/.paqad-ai/`, never a hardware or network identifier. |
| U-4 | Checkpoint time on a large repository; ignored files stay out | Answered | On this repository (6,978 tracked files, 40 MB `.git`): copying `.git/index` to a temp index then `add -A`, `write-tree`, `commit-tree` took about 110 ms; starting from `read-tree HEAD` took about 920 ms, so the copied index is used. No `node_modules/` or `.paqad/session/` in the tree; `.git/index` and `git stash list` unchanged. |

## Owner rulings

Made by the High Table chief on the developer's delegation, judged on scalability, maintenance, cost, security and usability.

| Question | Ruling and reason |
| --- | --- |
| Default numbers in HK-4 and EST-2 | `session_keep_days` 14, `ledger_keep_days` 90, `ledger_keep_changes` 50; estimate needs at least 5 past changes. Two weeks covers a paused session; 90 days and 50 changes keep enough history for estimates and audits while bounding disk; fewer than 5 changes gives a range too wide to help. |
| Automatic continue (RES-6) on by default | On, riding only the host's own auto-resume; no paqad switch. paqad never spawns an unattended agent (security, cost), and a switch over a host feature adds upkeep for no gain. |
| When to build S7 | Now, as the developer asked; the marketplace target stays inert until the repository variable is set, so nothing publishes by accident. |
| New config knobs | Only the four `housekeeping.*` settings. Every other value is a default, to keep the settings surface small. |

## SHOULDs not met or partly met

- MKT-3: the publish switch is deferred; the read-back gate is built and runs once the repository variable is set.
- HB-6: the age rule stays at 60 s fresh / 120 s stale; the process and boot id check makes a tighter number unnecessary.
- RES-6: met only through the host's auto-resume (Claude Code); other hosts get the one-step `paqad-ai resume --continue`.
- EST: size weighting is present in the estimate, but no change size is passed to it yet.

## Section 2 facts that no longer held

1. `hook.mjs` and `PLUGIN_REPO_URL` are gone.
2. There are three plugin repositories, not one.
3. The stage-evidence schema lived elsewhere than section 2 said; it now has a published schema in `runtime/schemas/read-surface/`.
4. `cost.json` had no schema; one is now published.
5. The report speed figure reads transcripts, not the cost file.
6. Feature bundle folders are named `change-<ULID>`.
7. There was a third copy of the age rule; liveness now goes through one judge in `src/health/heartbeat-liveness.ts`.

## Log

- 25 November 2026: requirements v1.0, this tracker and the build prompt added.
- 30 November 2026: S0 answered; S1 to S7 built in seven commits (b679fb2a, 02e66286, 8cfac60f, 2f38525e, 6ef9435f, b5f5bb73, 84ee06d0); owner rulings recorded; all slices In progress pending merge.
