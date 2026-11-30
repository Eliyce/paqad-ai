---
'paqad-ai': minor
---

A crashed Claude Code session no longer looks alive for two minutes. The session heartbeat (`.paqad/session/hud/<session>.live`) now carries `schema: paqad.heartbeat/1` with the agent's process id, the machine's boot id and a local host id, and every reader on the same machine treats the session as ended as soon as that process is gone; on another machine or boot only the 120-second age counts. `paqad-ai doctor` and the hooks share that one rule. The heartbeat keeps being written while `hud.band: false` hides the band, session start removes the heartbeats of ended sessions, and the heartbeat's JSON Schema and samples ship under `runtime/schemas/read-surface/`.
