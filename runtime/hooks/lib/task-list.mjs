// The task list sentence the prompt gate gives the agent. The HUD refusal in
// runtime/claude-plugin/mod/desktop-view.ts names the same list; task-list-strip.test.ts
// keeps the two equal. The product name goes in front (NAME-1).
export const TASK_LIST_BODY = {
  full: 'task list: Plan, Spec, Build, Review, Checks, Docs. Start each item with that word, in this order. Items before Plan (read the ticket) and after Docs (open the PR) are fine.',
  fast: 'task list: Plan, Build, Checks. Start each item with that word, in this order. Items before Plan and after Checks are fine.',
};

export function taskListSentences(name) {
  return { full: `${name} ${TASK_LIST_BODY.full}`, fast: `${name} ${TASK_LIST_BODY.fast}` };
}
