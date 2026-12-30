import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { MANAGED_HEADER } from '@/onboarding/decision-pause-contract-writer.js';
import {
  buildNarrationContractBody,
  buildNarrationContractDocument,
  ONE_DEVELOPMENT_AGENT_PARAGRAPH,
  PARALLEL_REVIEW_AND_DOCS_PARAGRAPH,
  RESUME_HANDOVER_TOKENS,
} from '@/onboarding/narration-contract-writer.js';
import { PAQAD_TERM_TRANSLATIONS, PAQAD_VERDICT } from '@/core/constants/paqad-voice.js';

describe('narration-contract-writer', () => {
  it('builds a body that starts with the narration-contract heading (no managed header)', () => {
    const body = buildNarrationContractBody();
    expect(body.startsWith('# paqad narration contract')).toBe(true);
    expect(body.startsWith(MANAGED_HEADER)).toBe(false);
  });

  it('tells the orchestrator to resolve the stage settings once and pass model and effort per stage', () => {
    const body = buildNarrationContractBody();
    const dispatch = body
      .split('\n')
      .find((line) => line.startsWith('2. Dispatch the stage agent'))!;
    expect(dispatch).toContain('`paqad-ai stage settings`');
    expect(dispatch).toContain(
      "it prints JSON giving each stage this project's `effort` and `model` and a `pass` string",
    );
    expect(dispatch).toContain(
      "pass that stage's `model` and `effort` on each stage Agent call when the value is not `inherit`",
    );
    expect(dispatch).toContain(
      'when a stage is set to `inherit` but its agent file carries a default effort, pass your OWN current effort level on that Agent call',
    );
    expect(body).toContain('a SubagentStart hook hands each stage agent a short stage brief');
    const router = readFileSync(join(process.cwd(), 'runtime/AGENT-ROUTER.md'), 'utf8');
    expect(router).toContain(dispatch);
  });

  it('documents the cadence, voice, and status-block format', () => {
    const body = buildNarrationContractBody();
    expect(body).toContain('## When paqad speaks (cadence)');
    expect(body).toContain('Handshake');
    expect(body).toContain('## Voice');
    expect(body).toContain('## Status-block format');
    expect(body).toContain('**▸ paqad**');
  });

  describe('who speaks, and on which channel', () => {
    it('AC-3: no longer promises that the hooks surface the narration for the agent', () => {
      expect(buildNarrationContractBody()).not.toContain(
        'the entry lines and the end-of-change receipt are surfaced for you',
      );
    });

    it('AC-3: puts the voice on the Claude Code and Codex agents themselves', () => {
      const body = buildNarrationContractBody();
      expect(body).toContain('On **Claude Code and Codex** YOU speak');
      expect(body).toContain('Never treat a hook as having spoken for you');
      expect(body).toContain('On **Gemini** the record hook is deliberately record-only');
    });

    it('AC-3: states per surface which channels actually render', () => {
      const body = buildNarrationContractBody();
      expect(body).toContain('Claude Code CLI');
      expect(body).toContain('Claude Code Desktop');
      expect(body).toContain('PreToolUse:<Tool> says:');
      expect(body).toContain('Your assistant text, final message of the turn');
    });

    it('states the placement rule mid-turn narration was silently missing', () => {
      const body = buildNarrationContractBody();
      expect(body).toContain('**final message of the turn**');
      expect(body).toContain('between tool calls');
    });
  });

  it('AC-5: isolates stages only on the lanes in stage_isolation_lanes', () => {
    const body = buildNarrationContractBody();
    expect(body).toContain(
      'Stage isolation applies on the lanes in `stage_isolation_lanes` (default: full) on a subagent-capable host. On other lanes, run every stage yourself in one context and mark each with `paqad-ai stage start/end`, exactly as on the fast lane.',
    );
    expect(body).not.toContain('no config knob');
    expect(body).toContain('**When the lane is unresolved.**');
  });

  it('names plan compile as the one place a lane is lowered', () => {
    expect(buildNarrationContractBody()).toContain(
      'The one exception is `plan compile`: when the classifier guessed full and the plan is small and safe',
    );
  });

  it('tells the agent to dispatch the remaining stages once the lane is raised back to full', () => {
    const body = buildNarrationContractBody();
    expect(body).toContain('raises it back to full once and prints one line');
    expect(body).toContain(
      'starting with the stage whose `stage start` printed that line, dispatch each stage to its own stage helper',
    );
    expect(body).toContain('Stages that ran inline before the raise stay accepted.');
  });

  it('seats the standing experts only on the lanes in spec_pipeline_experts_lanes', () => {
    expect(buildNarrationContractBody()).toContain(
      'The standing experts sit only on the lanes in `spec_pipeline_experts_lanes` (default: full).',
    );
  });

  it('AC-19: tells the orchestrator not to repeat the full test command on a green tree, and keeps the CI command', () => {
    const sentence =
      "After the checks stage is green, do not run the project's full test command again on the same files; `paqad-ai checks run` reuses the green run.";
    expect(PARALLEL_REVIEW_AND_DOCS_PARAGRAPH).toContain(sentence);
    expect(buildNarrationContractBody()).toContain(sentence);
    const router = readFileSync(join(process.cwd(), 'runtime/AGENT-ROUTER.md'), 'utf8');
    expect(router).toContain(sentence);
  });

  it('reuses the canonical verdict words', () => {
    const body = buildNarrationContractBody();
    expect(body).toContain(PAQAD_VERDICT.pass);
    expect(body).toContain(PAQAD_VERDICT.fail);
    expect(body).toContain(PAQAD_VERDICT.inconclusive);
  });

  it('lists every plain-English term translation from the canonical spec', () => {
    const body = buildNarrationContractBody();
    expect(body).toContain('## Plain-English translations');
    for (const { term, plain } of PAQAD_TERM_TRANSLATIONS) {
      expect(body).toContain(term);
      expect(body).toContain(plain);
    }
  });

  it('stays legible with the status glyphs stripped', () => {
    const stripped = buildNarrationContractBody().replace(/[🟢🔴🟡⚪]/gu, '');
    for (const word of ['good', 'failed', 'needs a look', 'skipped']) {
      expect(stripped).toContain(word);
    }
  });

  it('AC-46: tells the orchestrator to dispatch one expert subagent per seat in parallel, then the chief', () => {
    const body = buildNarrationContractBody();
    expect(body).toContain(
      'dispatch one `paqad-expert` subagent per seated role, all in parallel, in one message',
    );
    expect(body).toContain('Then dispatch one `paqad-chief-architect` subagent');
    expect(body.indexOf('paqad-expert')).toBeLessThan(
      body.indexOf('Then dispatch one `paqad-chief-architect`'),
    );
    expect(body).toContain('On a host with no subagents');
    const router = readFileSync(join(process.cwd(), 'runtime/AGENT-ROUTER.md'), 'utf8');
    expect(router).toContain('dispatch one `paqad-expert` subagent per seated role');
  });

  it('AC-47: resumes the planning agent as the specification stage on the full lane', () => {
    const body = buildNarrationContractBody();
    expect(body).toContain(
      '**Planning and specification in one agent (full lane).** When `paqad-planning` returns `completed`, do not dispatch `paqad-specification`. Resume the same agent with: "Planning is done. Continue as the specification stage for the same change. Run `paqad-ai stage brief specification` and follow it." When it returns after `experts record`, dispatch the expert seats and the chief in parallel as below, then resume the same agent again with: "The High Table has ruled. Continue the specification stage from the questions step." Follow the resume protocol below; its fresh-dispatch exit applies here the same way.',
    );
    expect(body).toContain(
      'then resume that same agent (the resume protocol above) to carry on from the questions step.',
    );
    expect(body).not.toContain('then dispatch the specification stage again');
  });

  it('AC-47: writes the resume protocol once, with one 150000-token threshold', () => {
    const body = buildNarrationContractBody();
    const protocol =
      "**The resume protocol.** On Claude Code resume a stage agent with `SendMessage` and its agent id; on Codex pick the tool by what your tool list has: `followup_task` when it is there, otherwise `send_input` (after `resume_agent` if the helper was closed). With neither, dispatch a fresh agent. Never resume with `send_message`: it only queues text and starts no turn. To stop a helper use `interrupt_agent`, or `close_agent` where that is the one listed. A resumed agent keeps its whole conversation, so it does not re-read what it already read, and it gets no new stage brief: when it moves to another stage, the resume message tells it to run `paqad-ai stage brief <stage>`. Dispatch a fresh agent instead only when the host cannot resume, refuses the resume or reports the agent gone, or when that agent's latest completion row (its newest `stage-agent` row with `event_status: completed` for that `agent_id`, never a sum of its rows) shows `tokens_not_recarried` above 150000. A fresh dispatch hands over in its prompt the files changed so far, the decisions made and what is left. Hosts with no resume (Cursor, Gemini CLI, Copilot, Windsurf, Junie and the rest) keep the fresh-dispatch flow: every stage in a new agent, and a stage that paused dispatched again after `paqad-ai decision resolve`.";
    expect(RESUME_HANDOVER_TOKENS).toBe(150000);
    expect(body).toContain(protocol);
    expect(body.split('**The resume protocol.**')).toHaveLength(2);
    expect(body.match(/150000/g)).toHaveLength(1);
    const router = readFileSync(join(process.cwd(), 'runtime/AGENT-ROUTER.md'), 'utf8');
    expect(router).toContain(protocol);
  });

  it('AC-48: runs development as one agent per change, resumed for each next task', () => {
    const body = buildNarrationContractBody();
    const paragraph =
      '**One development agent per change.** Development runs as ONE `paqad-development` agent per change. Dispatch it once with the whole plan. For anything development does after that (the next plan step, a fix after a paused decision, review fixes, acceptance-criteria test mapping, a fix after red checks), resume that same agent, naming what to do next. Follow the resume protocol below; its fresh-dispatch exit applies here the same way.';
    expect(body).toContain(paragraph);
    expect(body.indexOf(paragraph)).toBeLessThan(body.indexOf('**The resume protocol.**'));
    const router = readFileSync(join(process.cwd(), 'runtime/AGENT-ROUTER.md'), 'utf8');
    expect(router).toContain(paragraph);
  });

  it('AC-50: resumes the paused agent after decision resolve, never re-dispatching the same stage', () => {
    const body = buildNarrationContractBody();
    const paused = body.split('\n').find((line) => line.startsWith('3. When the stage returns'))!;
    expect(paused).toContain(
      'resolve it with `paqad-ai decision resolve`, then resume the paused agent with the answer (the resume protocol below).',
    );
    expect(body).not.toContain('re-dispatch the SAME stage');
    const router = readFileSync(join(process.cwd(), 'runtime/AGENT-ROUTER.md'), 'utf8');
    expect(router).not.toContain('re-dispatch the SAME stage');
    expect(router).toContain(paused);
  });

  it('AC-11 AC-49: never tells a host without resume to call a resume tool', () => {
    const body = buildNarrationContractBody();
    const noResume = body.slice(body.indexOf('Hosts with no resume'));
    const sentence = noResume.slice(0, noResume.indexOf('\n'));
    for (const host of ['Cursor', 'Gemini CLI', 'Copilot', 'Windsurf', 'Junie']) {
      expect(sentence).toContain(host);
    }
    expect(sentence).toContain('keep the fresh-dispatch flow');
    expect(sentence).not.toMatch(/SendMessage|send_input|followup_task/);
  });

  describe('the Codex helper tools', () => {
    const texts = () => [
      buildNarrationContractBody(),
      readFileSync(join(process.cwd(), 'runtime/AGENT-ROUTER.md'), 'utf8'),
    ];
    const lineOf = (text: string, start: string) =>
      text.split('\n').find((line) => line.startsWith(start))!;

    it('AC-7: names the resume and stop tools of both Codex tool sets, each in its role', () => {
      for (const text of texts()) {
        const resume = lineOf(text, '**The resume protocol.**');
        expect(resume).toContain('On Claude Code resume a stage agent with `SendMessage`');
        expect(resume).toContain(
          '`followup_task` when it is there, otherwise `send_input` (after `resume_agent` if the helper was closed)',
        );
        expect(resume).toContain('With neither, dispatch a fresh agent.');
        expect(resume).toContain('Never resume with `send_message`');
        expect(resume).toContain(
          '`interrupt_agent`, or `close_agent` where that is the one listed',
        );
      }
    });

    it('AC-8: waits in a loop on dispatch, on review with docs and on the expert seats, and never takes one return as finished', () => {
      const loop = 'call `wait_agent` again and again until every agent you started has returned';
      for (const text of texts()) {
        for (const start of [
          '2. Dispatch the stage agent',
          '**Review and documentation sync side by side',
          '**Run the High Table as subagents.**',
        ]) {
          expect(lineOf(text, start), start).toContain(loop);
        }
        const dispatch = lineOf(text, '2. Dispatch the stage agent');
        expect(dispatch).toContain('a return from `wait_agent` alone never means a stage finished');
        expect(dispatch).toContain('A timeout is not a failure');
        expect(dispatch).toContain('`paqad-ai stage report <agent_id>`');
        expect(text).not.toContain('on Codex use `send_input`.');
        expect(text).not.toContain('then `wait_agent` on both');
      }
    });

    it('AC-9: passes fork_turns as none for every paqad agent and never names fork_context', () => {
      for (const text of texts()) {
        expect(text).toContain(
          'When `spawn_agent` has `fork_turns`, pass `none` for every `paqad-*` agent (stage agents, expert seats and the chief architect)',
        );
        expect(text).not.toContain('fork_context');
      }
    });

    it('AC-10: names no Codex model and no Codex version in the resume and waiting text', () => {
      for (const text of texts()) {
        for (const start of [
          '**The resume protocol.**',
          '**Review and documentation sync side by side',
        ]) {
          expect(lineOf(text, start)).not.toMatch(/gpt-|\b\d+\.\d+/i);
        }
      }
    });
  });

  describe('review and documentation sync side by side', () => {
    const router = () => readFileSync(join(process.cwd(), 'runtime/AGENT-ROUTER.md'), 'utf8');

    it('AC-9: dispatches both together per host, after the one development agent, with step 4 pointing at it', () => {
      const body = buildNarrationContractBody();
      expect(PARALLEL_REVIEW_AND_DOCS_PARAGRAPH).toContain(
        'dispatch `paqad-review` and `paqad-documentation-sync` together',
      );
      expect(PARALLEL_REVIEW_AND_DOCS_PARAGRAPH).toContain('two Agent calls in one message');
      expect(PARALLEL_REVIEW_AND_DOCS_PARAGRAPH).toContain(
        'two `spawn_agent` calls, then call `wait_agent` again and again until every agent you started has returned',
      );
      expect(PARALLEL_REVIEW_AND_DOCS_PARAGRAPH).toContain('never on the first one back');
      expect(body.indexOf(PARALLEL_REVIEW_AND_DOCS_PARAGRAPH)).toBeGreaterThan(
        body.indexOf(ONE_DEVELOPMENT_AGENT_PARAGRAPH),
      );
      expect(body.indexOf(PARALLEL_REVIEW_AND_DOCS_PARAGRAPH)).toBeLessThan(
        body.indexOf('**The resume protocol.**'),
      );
      const step4 = body.split('\n').find((line) => line.startsWith('4. On `advance: true`'))!;
      expect(step4).toContain('Review and documentation sync side by side');
      expect(router()).toContain(PARALLEL_REVIEW_AND_DOCS_PARAGRAPH);
      expect(router()).toContain(step4);
    });

    it('AC-9: keeps the one-after-another sequence where parallel subagents are not available', () => {
      expect(PARALLEL_REVIEW_AND_DOCS_PARAGRAPH).toContain(
        'On the fast lane, on a host without parallel subagents, and on a host with no subagent dispatch, keep the one-after-another sequence: review, then documentation sync, then checks.',
      );
    });

    it('AC-10: a review fix goes through the one development agent, docs re-run only when affected, then checks once', () => {
      expect(PARALLEL_REVIEW_AND_DOCS_PARAGRAPH).toContain(
        'apply it only after both have returned, by resuming the one development agent',
      );
      expect(PARALLEL_REVIEW_AND_DOCS_PARAGRAPH).toContain(
        'whether the fix changes what the docs describe',
      );
      expect(PARALLEL_REVIEW_AND_DOCS_PARAGRAPH).toContain(
        'dispatch `paqad-documentation-sync` again only when the fix changes what the docs describe, otherwise go straight to checks',
      );
      expect(PARALLEL_REVIEW_AND_DOCS_PARAGRAPH).toContain(
        'dispatch `paqad-checks` once, on the final tree',
      );
    });

    it('AC-11: keeps a completed stage when the other fails or pauses, and checks waits for both', () => {
      expect(PARALLEL_REVIEW_AND_DOCS_PARAGRAPH).toContain(
        'fails, is blocked or pauses on a decision while the other completes, keep the completed stage and do not re-run it',
      );
      expect(PARALLEL_REVIEW_AND_DOCS_PARAGRAPH).toContain(
        'only after review and documentation sync have both returned completed',
      );
    });

    it('AC-12: the Background dispatch release list keeps a hold through another stage agent’s start', () => {
      const body = buildNarrationContractBody();
      const background = body.split('\n').find((line) => line.startsWith('**Background dispatch'))!;
      expect(background).toContain(
        "A `stage_start` written by a different paqad stage agent does not release a running agent's hold",
      );
      expect(background).toContain(
        "when documentation sync starts while review runs, review's hold stays",
      );
      expect(background).not.toContain('that does not carry the running agent');
      expect(router()).toContain(background);
    });
  });

  it('is a pure builder — repeated calls return identical content', () => {
    expect(buildNarrationContractBody()).toBe(buildNarrationContractBody());
    expect(buildNarrationContractDocument()).toBe(buildNarrationContractDocument());
  });

  it('wraps the body with the managed header in document form', () => {
    const doc = buildNarrationContractDocument();
    expect(doc.startsWith(MANAGED_HEADER)).toBe(true);
    expect(doc).toBe(`${MANAGED_HEADER}\n\n${buildNarrationContractBody()}`);
  });
});

describe('the orchestrator protocol for stage returns', () => {
  const router = readFileSync(join(process.cwd(), 'runtime', 'AGENT-ROUTER.md'), 'utf8');

  it('AC-20: acts on the stage report row and tells the developer the reason from it', () => {
    const body = buildNarrationContractBody();
    for (const text of [body, router]) {
      expect(text).toContain('run `paqad-ai stage report <agent_id>` and act on the JSON');
      expect(text).toContain('tell the developer which stage stopped and the `reason`');
      expect(text).toContain('tell them that reason, not the claim');
      expect(text).toContain('Follow `resume_advice`');
      expect(text).not.toContain('No gate reads `advance`');
    }
  });

  it('AC-8: a return with no Status line is checked against the ledger and resumed once', () => {
    const body = buildNarrationContractBody();
    for (const text of [body, router]) {
      expect(text).toContain("read the change's `stage-evidence.jsonl`");
      expect(text).toContain('end` row with its artifact, treat the return as `completed`');
      expect(text).toContain('resume the same agent once, naming what is left');
      expect(text).toContain('second return also has no Status line');
    }
  });

  it('AC-9: red checks never advance and plugin agents are named with their namespace', () => {
    const body = buildNarrationContractBody();
    for (const text of [body, router]) {
      expect(text).toContain('is red never advances, whatever its Status line');
      expect(text).toContain('`paqad:paqad-<stage>` agent the paqad plugin provides');
      expect(text).toContain('`paqad-<stage>` when the session lists only that name');
    }
  });

  it('the specification agent hands the High Table seats back with NEEDS_CONTEXT', () => {
    expect(router).toContain(
      'returns after `experts record` with `Status: NEEDS_CONTEXT` naming the seated roles',
    );
  });
});
