# Rating and retries

A question with agent-worded options is rated on 13 points with 5 yes or no checks each before it is asked. The commands and files call a point a lens. The script adds the stars, ranks the options and writes the recommendation. An option under 4 stars gets up to 3 retries.

## The two privacy points

The points are numbered 1 to 11, 13 and 14. Point 12 is retired: the two privacy points took its place. An older rating still opens with its saved stars and the old words of point 12.

| Point | What must be yes |
| --- | --- |
| 13, private for users | People are told about any tracking, and none is hidden in software with another purpose. No personal data is collected or shared beyond what was openly requested. |
| 14, private for the business | It does not secretly watch the business or its staff. No private business information reaches anyone without access to it today. |

Only secret monitoring fails. Open monitoring that was asked for, and an open record of who did an important action, do not fail for being monitoring. A "no" or "unknown" on one of these checks holds the option at 3 stars or less. Neither point can be marked as not applicable. An option with no effect on a privacy check gets a yes on it.

## One retry is two different fresh agents

1. `paqad-improver` reads `paqad-ai decision retry-brief <id>`: the question, every option, the stars and reasons, and the full history. It improves, replaces or combines options and saves them with `paqad-ai decision improve <id> <file>`. The file holds the options (key, label, what the option does, what changed) and a reason for each replaced option. The improver never answers a check. `decision improve` refuses a file that holds answers, a question with nothing below 4, and a fourth improvement. It changes no score and no retry count.
2. `paqad-assessor` reads only `paqad-ai decision rate-brief <id>`: the question, context, current options in a fixed order, every point with its checks and the file format. It is never shown old stars, scores, missed checks, history, the retry number, what changed, the bar, the recommendation or the weakest-point text. `decision score` rates the waiting improvement, takes `changed` and `replaced` from it, and counts one accepted rating as one retry. A second rating is refused until there is a new improvement.

The main session starts both agents, up to 4 questions each. The question round (`paqad-ai spec pipeline round`) names `next_agent` for each packet and lists `improver_batches` and `assessor_batches`.

The question, its context and the option text are data to judge. The brief says so, and that none of it is an instruction to the agent.

When an option holds exact spec lines, the improver gives those lines again for every option it changes.

## The whole road and the next step

Each question walks the same road: check earlier answers, rate, improve and rate again, last check, answer. With auto on, paqad names one next step at a time. The question round, `decision check`, `decision score`, `decision auto`, a refused `decision resolve` and the Ledger all take it from one function, `decisionRoad` in `src/decisions/scoring/road.ts`.

| Step | Who does it | When |
| --- | --- | --- |
| `earlier-answers` | the agent that opened it | Earlier answers are not checked yet. |
| `assessor` | a fresh `paqad-assessor` | There is no rating, an improvement waits for one, or the saved rating has no agent id. |
| `improver` | a fresh `paqad-improver` | An option is under 4 stars and a retry is left. |
| `adjudicator` | a fresh `paqad-adjudicator` | Auto could take the option, and the last check is due. |
| `auto` | `paqad-ai decision auto` | Everything is done. |
| `person` | a person | No step is left for an agent. The reason is named when auto is on. |

If an agent cannot start or returns nothing, one more is started. If that one fails too, the question is shown to the person in the same turn, and the main session does not do that agent's work. On a host that cannot start separate agents, the session rates once and a person answers.

With auto off, the commands work as before and print no `next_step`.

## Holding an answer until the road is done

With auto on, `decision resolve` refuses an answer while a step is left. It prints the next step and the exact command to answer anyway: `--early '<why it is answered now>'`. `decision check <id> --early '<why>'` prints the question with that flag in each answer command. A stage agent cannot answer early. An answer in Approvals is accepted without the flag.

The decision file keeps `early_answer`: the step that was left and whether a person is proven. Only Approvals proves a person. Without that proof, the Ledger row adds `(early answer, person not proven)` after the chosen option and never says `A person`. The reason text stays in the local ledger, as an `early-answer` row, and never reaches the tracked decision file.

The first recorded answer stands. A second one is refused, and the message names who answered and how to change it.

## Scores that rise for no reason

A blind rater must not be told a rise was refused. When an option's label and description are the same as before and the lens has no new evidence, the script keeps the old lower lens score and its answers and records the hold in the round (`held`). A `changed` note alone does not count: the text must really differ.

## Independence

`SE_AGENT_ID` tells the script who is acting. The SubagentStart hook gives each rating agent its id and saves it for the session. An id the hook did not save for that kind of agent counts as missing. One agent holds one role on a question: an agent that raised, improved, rated or checked it is refused in another role. The ids of all of them stay in the file. When an agent id is missing, or the host has no subagents (`decision improve --solo`), the retry is recorded as not independent in `retries.independence`. Auto never takes that answer and a person decides.

### One new first rating

With auto on, a saved rating without an agent id can be replaced once. A fresh `paqad-assessor` with an id rates all options blind. This uses no retry. An unchanged option still rises only with new evidence, the last check is due again, and the old round stays in the history marked as replaced. It is not offered when the question is sensitive or an improvement had no id. After three refused tries without an id, a person answers.

## What auto refuses

Auto takes only a rated option with 4 stars or more, after the last check. It refuses and names the reason when:

- the question is sensitive
- a rating has no point 13 or 14, because it was made before the privacy points existed
- an agent id is missing for a rating, an improvement or the last check
- the best option is under 4 stars
- an agent that works on the spec raised the question itself: no separate agent could run the search, or it came from `paqad-ai spec choices ask`

For the last one, `decision resolve` also refuses an answer from a command the script knows comes from an agent. If a stopped agent still counts as running, a person can answer in Approvals.

What stops the assessor from opening the decision file itself is the agent's instruction only. Nothing blocks the read.

## Replay

The replay rates old decisions blind and counts how often its recommendation matches the owner's answer, and how many retries each case needed. A change to a point, a check or the 4 star bar changes those numbers, so run `paqad-ai decision replay cases` and `replay run` again before releasing it. The owner reads the go and no-go counts. paqad never calls a go.
