import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createProgram } from '@/cli/program.js';
import { PATHS } from '@/core/constants/paths.js';
import { openFeatureChange } from '@/feature-evidence/stage-ledger.js';
import { writeWorkflowState } from '@/pipeline/workflow-state.js';
import { persistLedgerSessionId } from '@/rag-ledger/session.js';

import { countWords } from '../../../../runtime/claude-plugin/mod/decision-counts.ts';
import { drawDesktopLedger } from '../../../../runtime/claude-plugin/mod/desktop-ledger.tsx';
import { buildDesktopLedger } from '../../../../runtime/claude-plugin/mod/desktop-view.ts';
import { parseSnapshot } from '../../../../runtime/claude-plugin/mod/model.ts';
import { NOW } from '../../../../runtime/claude-plugin/mod/test/fixtures.ts';
import { asAgent, improvementFor, option, scoreFile } from '../../decisions/scoring/fixtures.js';
import { byKey, texts, ui } from './drawn.ts';

const SES = 'ses-decision-refresh';
const WEAK = {
  5: { answers: ['no', 'no', 'yes', 'yes', 'yes'] as const, short: 'Adds a model call' },
};

describe('the real decision commands refresh what the HUD draws', () => {
  let root: string;
  let printed: string[];

  beforeEach(() => {
    vi.stubEnv('SE_SESSION', SES);
    vi.stubEnv('SE_AGENT_ID', '');
    root = mkdtempSync(join(tmpdir(), 'paqad-decision-refresh-'));
    mkdirSync(join(root, '.paqad/configs'), { recursive: true });
    writeFileSync(join(root, 'package.json'), '{\n  "name": "x"\n}\n');
    writeFileSync(join(root, PATHS.FRAMEWORK_PATH), `${process.cwd()}/runtime\n`);
    writeFileSync(join(root, '.paqad/configs/decisions.yaml'), 'schema_version: 1\nauto: true\n');
    openFeatureChange(root, SES, { adapter: 'claude-code', title: 'refresh', lane: 'full' });
    persistLedgerSessionId(root, SES);
    writeWorkflowState(root, SES, {
      active: { workflow: 'feature-development', lane: 'full', reason: 'a full change' },
      paused: [],
    });
    for (const method of ['log', 'error', 'warn'] as const) {
      vi.spyOn(console, method).mockImplementation((text: unknown) => {
        printed.push(String(text));
      });
    }
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    process.exitCode = undefined;
    rmSync(root, { recursive: true, force: true });
  });

  async function decision(agent: string | null, ...args: string[]): Promise<string> {
    printed = [];
    asAgent(root, agent, () => undefined);
    vi.stubEnv('SE_AGENT_ID', agent ?? '');
    await createProgram().parseAsync([
      'node',
      'paqad-ai',
      'decision',
      ...args,
      '--project-root',
      root,
    ]);
    vi.stubEnv('SE_AGENT_ID', '');
    const out = printed.join('\n');
    expect(process.exitCode, out).toBeUndefined();
    return out;
  }

  function fileOf(body: unknown): string {
    const path = join(root, '.paqad/tmp-answers.json');
    writeFileSync(path, JSON.stringify(body));
    return path;
  }

  function drawn() {
    const snapshot = parseSnapshot(
      readFileSync(join(root, '.paqad/session/hud', `${SES}.json`), 'utf8'),
    )!;
    const ledger = buildDesktopLedger({
      snapshot,
      unbound: false,
      unavailable: false,
      tab: 'decisions',
      now: NOW,
      specText: null,
      openedDecision: null,
    });
    const noop = () => undefined;
    const tab = drawDesktopLedger(
      ui,
      ledger,
      { sides: false, seat: null, decision: null },
      { tab: noop, answer: noop, sides: noop, seat: noop, decision: noop, showAll: noop },
    );
    return { count: countWords(snapshot), tab };
  }

  it('AC-74: create, score, improve, adjudicate, auto and overrule each change the tab and the count', async () => {
    const weak = scoreFile(option('inline', WEAK as never), option('ledger', WEAK as never));
    const strong = scoreFile(option('inline'), option('ledger'));
    const created = await decision(
      null,
      'create',
      '--category',
      'architecture-path',
      '--title',
      'Where do stops live?',
      '--context',
      'Two places fit.',
      '--option',
      'inline=In the route file',
      '--option',
      'ledger=In the map file',
    );
    const id = /D-[0-9A-Z]{26}/u.exec(created)![0];
    const shows = (count: string, word: string) => {
      const { count: counted, tab } = drawn();
      expect(counted).toBe(`Decisions: ${count}`);
      const row = texts(byKey(tab, `paqad-decision-row-${id}`));
      expect(row).toContain('Where do stops live?');
      expect(row).toContain(word);
    };
    shows('1 being rated', 'Rating');
    await decision('rater-0', 'score', id, fileOf(weak));
    shows('1 being rated', 'Improving (retry 1 of 3)');
    await decision('improver-1', 'improve', id, fileOf(improvementFor(root, id, strong, 'one')));
    shows('1 being rated', 'Rating');
    await decision('rater-1', 'score', id, fileOf(strong));
    shows('1 being rated', 'Last check');
    const checked = { adjudicator: { agent: 'paqad-adjudicator' }, flips: [] };
    await decision('judge-1', 'adjudicate', id, fileOf(checked));
    await decision(null, 'auto', id);
    shows('1 decided', 'AI');
    const resolved = JSON.parse(
      readFileSync(join(root, '.paqad/decisions/resolved', `${id}.json`), 'utf8'),
    ) as { chosen: string };
    await decision(null, 'overrule', id, resolved.chosen === 'inline' ? 'ledger' : 'inline');
    expect(drawn().count).toBe('Decisions: 2 decided');
    expect(texts(drawn().tab)).toContain('A person');
  });
});
