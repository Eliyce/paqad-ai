# Paqad Product Discovery

Paqad Product Discovery helps you understand a product and plan work on it, without reading code.
Ask what the product does today, turn an idea into clear tickets, improve a ticket you already have,
get a size estimate for a piece of work, or plan the next sprint. Answers come from the repository
you connect, in plain business words.

## What you need

- ChatGPT with code execution turned on.
- Access to the repository: connect it through a source such as the GitHub app, or upload the
  project documents to the chat. The plugin works with any repository. It gives its best answers
  when the repository has project documents, and still answers from the code when it does not.
- Optional: a tracker connector such as the Jira connector, if you want the plugin to post tickets
  for you or to work from the epics and tickets you already have. Without it, you can download the
  tickets as a file and add them to any tracker yourself. With the Jira connector and no
  repository, the plugin can still shape an idea from your existing tickets, which show what was
  planned, not what is built.

## Install

From the ChatGPT plugin directory: find Paqad Product Discovery and select Install.

## How to start

Start with `/start` and say what you want. It sends you to the right skill. You can also call a skill
directly:

| Skill | What it does |
|---|---|
| `/start` | The front door. Tell it what you want and it picks the right skill for you. |
| `ask` | Answers a question about what the product does today, with its sources. |
| `discover` | Walks an idea from a rough thought to ready tickets, one step at a time. |
| `refine-ticket` | Improves an existing ticket and changes it only when you approve. |
| `size-work` | Suggests a size for a piece of work, based on similar past work. |
| `plan-sprint` | Proposes a sprint plan and assigns the work when you approve. |

## Example prompts

- `/start what does the checkout do today?`
- `Turn this idea into tickets: let shoppers save a basket for later`
- `Refine PROJ-123`
- `Size this work: add a gift message at checkout`
- `Plan the next sprint`

## What it reads and writes

- It only reads. It never edits, runs or installs anything in your repository.
- It reads the project documents and the code by names, and opens only a few files per answer. It
  never reads secrets, environment files or dependency folders.
- When you shape an idea, it may also read existing epics and tickets in each tracker project
  listed for your system, and pages in its Confluence, SharePoint or Google Drive locations: no
  more than 25 search results, 10 opened tickets and 10 opened pages in a run. It never reads
  comments, attachments or people's names, and it never reads projects not listed for your system.
- Your systems list lives in the plugin's Systems setting or in a `paqad systems:` block in your
  Project instructions. The plugin never stores or writes it. If you use both paqad plugins, paste
  the same list in each.
- It writes nothing outside its own working folder, except the doc pages copy-docs writes after
  you approve the page list by saying "copy it"; those are only created or updated, never deleted.
  Tickets reach your tracker only through the
  tracker connector, and only after you approve them. You can put them under a new epic or under
  an epic that already exists; an existing epic is never changed.
- The publisher runs no server and collects nothing. Your AI host processes what the plugin reads,
  under the host's own terms, and your tracker receives search words taken from your idea and only
  the ticket text you approve.
- Every answer ends with one short source line, such as "paqad, from code only", so you know what
  the answer is based on.
- When an answer is limited because the repository is not fully set up, the plugin may show one
  short note, at most once per conversation, with a link to an information page:
  https://paqad.ai/?src=discovery-plugin. The `src=discovery-plugin` tag is the same for everyone.
  It carries no personal data, no repository data and nothing from your questions.

## Privacy

Read the full privacy policy in the PRIVACY.md file of this plugin, or at
https://github.com/Eliyce/paqad-product-discovery-plugin/blob/main/PRIVACY.md.

## Support

Report a problem or ask a question at https://github.com/Eliyce/paqad-product-discovery-plugin/issues,
or email haider@eliyce.com.

## License

MIT. See the LICENSE file.
