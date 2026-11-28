---
'paqad-ai': minor
---

paqad now ships an OpenAI plugin for Codex CLI and the Codex desktop app. Add it with `codex plugin marketplace add Eliyce/paqad-openai-plugin`, install paqad from the Plugins list, then trust paqad's hooks in `/hooks` (CLI) or Settings > Hooks (app). Codex asks you to trust them again after every paqad release, and until you do paqad is installed but not enforcing anything. paqad needs Codex 0.147.0 or later. Every release now publishes the plugin to `Eliyce/paqad-openai-plugin`.

At session start in a project set up for paqad, the plugin writes all 13 paqad agents into `.codex/agents/` and their recipes into `.agents/skills/`, both kept out of git, and asks you once to restart Codex when it first writes them. When `paqad-ai` is not on your PATH, it tells the agent how to run it from the plugin. The npm route's `.codex/hooks.json` now also wires the SubagentStart hook and the Bash write guard, and Codex gets the five onboarding agents too. When both the plugin and the npm route are installed, the plugin takes over.
