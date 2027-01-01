import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';

import { recordRatingAgentStart } from '@/decisions/rating-agents.js';
import { currentFeature, openFeatureChange } from '@/feature-evidence/stage-ledger.js';
import type { ChoiceFacts } from '@/spec/choice-blockers.js';
import { requestHash, specLines } from '@/spec/choice-record.js';
import { choicesBrief, recordChoices, type RecordedSearch } from '@/spec/choice-search.js';
import type { SearchFacts } from '@/spec/search-blockers.js';
import { savedRequest, writeRequest } from '@/spec-pipeline/run-store.js';

export const NO_CHOICES_LINE = 'No choices: the request settles everything.';

export const REQUEST_TEXT = 'Show a greeting. Keep "small" files.';

export function searchFacts(markdown = '', overrides: Partial<SearchFacts> = {}): SearchFacts {
  return {
    record: {
      spec_file: 'spec.md',
      request_hash: requestHash(REQUEST_TEXT),
      runs: [
        {
          kind: 'full',
          at: '2026-12-01T00:00:00.000Z',
          agent_id: 'finder-1',
          separate: true,
          writer_known: true,
        },
      ],
      lines: specLines(markdown),
      added: [],
      found: [],
      quotes: {},
      decisions: {},
      read_as_settled: [],
    },
    request_changed: false,
    state: { unread: [], removed: [], quotes_due: [], decisions_due: [], kept: [] },
    unanswered: [],
    run_search: 'Run the search.',
    signed_by: null,
    ...overrides,
  };
}

export function choiceFacts(overrides: Partial<ChoiceFacts> = {}): ChoiceFacts {
  return {
    request: REQUEST_TEXT,
    request_additions: [],
    request_missing: 'Save the request first.',
    decisions: {},
    rules: new Set(),
    search: searchFacts(),
    ...overrides,
  };
}

export function asFinder<T>(root: string, session: string, action: () => T, id = 'finder-1'): T {
  recordRatingAgentStart(root, {
    kind: 'choice-finder',
    agentId: id,
    payload: { session_id: session },
  });
  const before = { SE_SESSION: process.env.SE_SESSION, SE_AGENT_ID: process.env.SE_AGENT_ID };
  process.env.SE_SESSION = session;
  process.env.SE_AGENT_ID = id;
  try {
    return action();
  } finally {
    for (const [name, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

interface BriefText {
  judge_quotes: string[];
  judge_decisions: { decision_id: string }[];
  spec_lines: { text: string }[];
}

export function searchSpec(
  root: string,
  session: string,
  specFile: string,
  result: Record<string, unknown> = {},
): RecordedSearch {
  const dir = currentFeature(root, session)!;
  return asFinder(root, session, () => {
    const brief = choicesBrief(root, dir, specFile) as BriefText;
    const words = brief.spec_lines.at(-1)!.text.trim();
    return recordChoices(root, dir, {
      found: [],
      quotes: brief.judge_quotes.map((id) => ({
        choice_id: id,
        verdict: 'yes',
        spec_words: words,
      })),
      decisions: brief.judge_decisions.map(({ decision_id }) => ({
        decision_id,
        verdict: 'same',
        spec_words: words,
      })),
      ...result,
    });
  });
}

export function readyToFreeze(root: string, session: string, specPath: string): string {
  if (currentFeature(root, session) === null) {
    openFeatureChange(root, session, { adapter: 'claude-code' });
  }
  const dir = currentFeature(root, session)!;
  if (savedRequest(root, dir) === null) writeRequest(root, dir, REQUEST_TEXT);
  searchSpec(root, session, relative(root, specPath));
  return dir;
}

export function writeSpecFile(root: string, name: string, lines: readonly string[]): string {
  mkdirSync(root, { recursive: true });
  const path = join(root, name);
  writeFileSync(path, lines.join('\n'));
  return path;
}

export const readSpecFile = (root: string, name: string): string =>
  readFileSync(join(root, name), 'utf8');
