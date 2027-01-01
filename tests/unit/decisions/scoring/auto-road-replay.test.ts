import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createPendingDecision, readPendingContractPacket } from '@/decisions/authoring.js';
import { adjudicate } from '@/decisions/scoring/adjudicate.js';
import { takeAutoPick } from '@/decisions/scoring/auto-pick.js';
import { recordAutoAtStart } from '@/decisions/scoring/auto.js';
import { improveDecision } from '@/decisions/scoring/improve.js';
import { scoreDecision } from '@/decisions/scoring/score-check.js';
import { featureChangeKey } from '@/feature-evidence/paths.js';
import { openFeatureChange } from '@/feature-evidence/stage-ledger.js';
import { buildQuestionRound, type RoundPacket } from '@/spec-pipeline/round.js';

import { improvementFor, option, scoreFile } from './fixtures.js';

const HOOK = join(process.cwd(), 'runtime/hooks/stage-agent-start.mjs');
const SESSION = 'ses_bakery';
const WEAK = {
  5: { answers: ['no', 'no', 'yes', 'yes', 'yes'] as const, short: 'Adds a model call' },
};

const NEVER = 99;
const RETRIES_NEEDED: Record<string, number> = {
  'Where does the bakery keep its opening hours?': 0,
  'Who sees a cake order first?': 0,
  'When is a loaf marked as sold out?': 0,
  'How is a late pickup shown?': 1,
  'Which bread comes first in the list?': 1,
  'Where are allergy notes shown?': 1,
  'How long is a basket kept?': 2,
  'What happens to an unpaid order?': 3,
  'How are two shops told apart?': NEVER,
  'Where is a broken oven reported?': NEVER,
  'How is a discount rounded?': NEVER,
};

describe('a whole change with auto on, following only the named next steps', () => {
  let root: string;
  let dir: string;
  let started = 0;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'paqad-replay-'));
    mkdirSync(join(root, '.paqad/configs'), { recursive: true });
    writeFileSync(join(root, '.paqad/framework-path.txt'), '~/.paqad-ai/current\n');
    writeFileSync(join(root, 'package.json'), '{\n  "name": "x"\n}\n');
    writeFileSync(join(root, '.paqad/configs/decisions.yaml'), 'schema_version: 1\nauto: true\n');
    dir = openFeatureChange(root, SESSION, { adapter: 'claude-code', title: 'bakery' });
    recordAutoAtStart(root, featureChangeKey(dir));
    vi.stubEnv('SE_SESSION', SESSION);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  });

  function startAgent(name: string): string {
    started += 1;
    const agentId = `${name}_${started}`;
    const run = spawnSync('node', [HOOK], {
      input: JSON.stringify({
        session_id: SESSION,
        agent_id: agentId,
        agent_type: `paqad:paqad-${name}`,
        hook_event_name: 'SubagentStart',
      }),
      env: { PATH: process.env.PATH ?? '', HOME: root, PAQAD_PROJECT_ROOT: root },
      encoding: 'utf8',
    });
    return /SE_AGENT_ID=(\w+)/u.exec(run.stdout)![1];
  }

  function ratingFor(id: string) {
    const packet = readPendingContractPacket(root, id)!;
    const retry = packet.improvement ? (packet.retries?.count ?? 0) + 1 : 0;
    const good = retry >= RETRIES_NEEDED[packet.title];
    return good
      ? scoreFile(option('a'), option('b'))
      : scoreFile(option('a', WEAK as never), option('b', WEAK as never));
  }

  function runStep(step: string, packets: RoundPacket[]): void {
    if (step === 'auto') {
      for (const { id } of packets) expect(takeAutoPick(root, id).taken).toBe(true);
      return;
    }
    vi.stubEnv('SE_AGENT_ID', startAgent(step));
    for (const { id } of packets) {
      if (step === 'assessor') scoreDecision(root, id, ratingFor(id));
      if (step === 'improver') {
        const tag = `v${readPendingContractPacket(root, id)!.retries!.count + 1}`;
        improveDecision(root, id, improvementFor(root, id, ratingFor(id), tag));
      }
      if (step === 'adjudicator') {
        adjudicate(root, id, { adjudicator: { agent: 'paqad-adjudicator' }, flips: [] });
      }
    }
    vi.stubEnv('SE_AGENT_ID', '');
  }

  it('AC-1 AC-14 auto takes 8 of 11 and 3 reach the person below 4 stars', () => {
    const ids = Object.keys(RETRIES_NEEDED).map(
      (title) =>
        createPendingDecision(root, {
          category: 'architecture-path',
          title,
          context: 'The bakery needs one way.',
          options: [
            { option_key: 'a', label: 'The first way' },
            { option_key: 'b', label: 'The second way' },
          ],
          change: featureChangeKey(dir),
          scored: true,
        }).id,
    );
    for (let pass = 0; pass < 20; pass += 1) {
      const open = buildQuestionRound(root, dir).packets.filter(
        (packet) => packet.next_step!.step !== 'person',
      );
      if (open.length === 0) break;
      const step = open[0].next_step!.step;
      runStep(
        step,
        open.filter((packet) => packet.next_step!.step === step),
      );
    }
    const left = buildQuestionRound(root, dir).packets;
    expect(left).toHaveLength(3);
    for (const packet of left) {
      expect(packet.next_step!.reason).toMatch(/3 stars after 3 retries, below the bar of 4/);
    }
    const taken = ids.filter((id) => !left.some((packet) => packet.id === id));
    expect(taken).toHaveLength(8);
    for (const id of taken) {
      const file = JSON.parse(
        readFileSync(join(root, '.paqad/decisions/resolved', `${id}.json`), 'utf8'),
      ) as {
        decided_by: { kind: string };
        score_check: { rated_by: string };
        retries: { count: number; raters: string[]; improvers: string[] };
        adjudication: { agent_id: string };
      };
      expect(file.decided_by.kind).toBe('ai');
      expect(file.score_check.rated_by).toMatch(/^assessor_/);
      expect(file.retries.raters).toHaveLength(file.retries.count + 1);
      expect(file.retries.improvers).toHaveLength(file.retries.count);
      expect(file.adjudication.agent_id).toMatch(/^adjudicator_/);
    }
  }, 60_000);
});
