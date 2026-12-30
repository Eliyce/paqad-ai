# Rating and retries

A question with agent-worded options is rated on 12 lenses with 5 yes or no checks each before it is asked. The script adds the stars, ranks the options and writes the recommendation. An option under 4 stars gets up to 3 retries.

## One retry is two different fresh agents

1. `paqad-improver` reads `paqad-ai decision retry-brief <id>`: the question, every option, the stars and reasons, and the full history. It improves, replaces or combines options and saves them with `paqad-ai decision improve <id> <file>`. The file holds the options (key, label, what the option does, what changed) and a reason for each replaced option. The improver never answers a check. `decision improve` refuses a file that holds answers, a question with nothing below 4, and a fourth improvement. It changes no score and no retry count.
2. `paqad-assessor` reads only `paqad-ai decision rate-brief <id>`: the question, context, current options in a fixed order, the 12 lenses and the file format. It is never shown old stars, scores, missed checks, history, the retry number, what changed, the bar, the recommendation or the weakest-point text. `decision score` rates the waiting improvement, takes `changed` and `replaced` from it, and counts one accepted rating as one retry. A second rating is refused until there is a new improvement.

The main session starts both agents, up to 4 questions each. The question round (`paqad-ai spec pipeline round`) names `next_agent` for each packet and lists `improver_batches` and `assessor_batches`.

## Scores that rise for no reason

A blind rater must not be told a rise was refused. When an option's label and description are the same as before and the lens has no new evidence, the script keeps the old lower lens score and its answers and records the hold in the round (`held`). A `changed` note alone does not count: the text must really differ.

## Independence

`SE_AGENT_ID` tells the script who is acting. The SubagentStart hook gives each rating agent its id. The script refuses a rating from the agent that improved the options, and an Adjudicator that raised, improved or rated the question. When an agent id is missing, or the host has no subagents (`decision improve --solo`), the retry is recorded as not independent in `retries.independence`. Auto never takes that answer and a person decides.

What stops the assessor from opening the decision file itself is the agent's instruction only. Nothing blocks the read.

## Replay

The replay rates old decisions blind and counts how often its recommendation matches the owner's answer, and how many retries each case needed. A change to a lens, a check or the 4 star bar changes those numbers, so run `paqad-ai decision replay cases` and `replay run` again before releasing it. The owner reads the go and no-go counts. paqad never calls a go.
