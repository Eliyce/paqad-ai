# Codex CLI (AGENTS.md) — Technical View

> Module: **Adapter Onboarding (LLM platform entry files)** (`adapter-onboarding`) · Layer: `cli-commands` · Feature slug: `codex-cli`

## Module Boundaries

Source directories owned by this feature:

- `src/adapters`
- `src/onboarding/file-writer.ts`

Generated outputs (when applicable):

- `AGENTS.md`


## Entry Points

- CLI entry: `paqad-ai codex cli` (verify exact flag set in the source).

## Data Model / Schema

- Tables, JSON schemas, or YAML schemas owned by this feature.
- For `cli-commands` modules, this usually means the file shape under `.paqad/` or
  the validated input/output contract.

## API / Interface Contract

- Public functions exported from the source files above.
- CLI flags / arguments (if applicable).
- Agent-callable skill names or workflow trigger phrases (if applicable).

## State Management

- What state this feature reads.
- What state this feature writes.
- Where that state is persisted (`.paqad/**`, project files, in-memory only).

## Error Codes

- Structured error IDs emitted by this feature.
- Mapping from error ID → user-facing message → recovery action.

## Dependencies

- **Internal:** other paqad-ai modules this feature imports or calls.
- **External:** npm packages, system binaries (`node`, `git`, etc.).
- **Runtime data:** files that must already exist before this feature runs.

## Configuration

- Environment variables read.
- Config keys in `.paqad/project-profile.yaml` or `.paqad/onboarding-manifest.json`.
- Default values and override precedence.
- The npm route writes `.codex/hooks.json`, which now wires SubagentStart (`stage-agent-start.mjs codex-cli`) and the Bash write guard (`stage-agent-write-guard.mjs codex-cli`), and `.codex/agents/paqad-*.toml` for all 17 paqad agents. A Codex agent file has no tool list, so the edit limit of `paqad-choice-finder` is only an instruction there.
- The plugin route (the OpenAI plugin, Codex 0.147.0 or later) reads `hooks/hooks.json` under the plugin root, and its SessionStart writes `.codex/agents/paqad-*.toml` and `.agents/skills/paqad-*-recipe/`, git-ignored. SubagentStart and the Bash guard are wired there too. See [Claude Plugin](../../../claude-plugin/index/summary.md#the-openai-plugin-for-codex).
- When both routes are present, the plugin removes only paqad's own entries from `.codex/hooks.json`: an entry that runs a known paqad hook file inside a `hooks/` folder. Other entries, including a user script such as `paqad-notify.mjs`, stay. The plugin's background update runs `update --silent --codex-plugin`, which skips writing `.codex/hooks.json`, so the file does not flip back and forth.
- The router tells the Codex agent that when no `paqad <version> hooks are active in this Codex session.` line appeared, it stops feature work, never claims a stage was enforced, and asks the developer to approve paqad's hooks in `/hooks` (CLI) or Settings > Hooks (app) and start a new session.
- With a committed `.paqad/configs/bundle.yaml`, the hooks in `.codex/hooks.json` run through the
  per-bundle link `~/.paqad-ai/bundles/<slug>/current`, which session start repoints at the
  bundling plugin's data copy. Agent files use the bundle's agent prefix, self-update is off and
  managed_version pins the version. See the Claude Code technical view, "Bundled by another plugin".
- In bundled mode Codex session start also shows the checks-off warning, resets the managed
  version and names the bundling plugin in its version-mismatch line, the same as Claude.
- The AGENTS.md fallback warns "Checks are off: <display name> missing" with the fix instead of
  carrying on quietly. Disabled still means act as a normal assistant.

## Testing Entry Points

- Unit test files that cover `codex-cli` directly.
- Integration tests that exercise this feature end-to-end.
- Manual verification commands (CLI invocations, agent prompts).

## Observability

- Console output / log lines emitted.
- Tracker writes (`.paqad/doc-progress.json`, `.paqad/stack-drift.json`, etc.).
- Exit codes (for CLI features).
