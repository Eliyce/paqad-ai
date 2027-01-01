import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';
import YAML from 'yaml';

import { createPendingDecision } from '@/decisions/authoring.js';
import { rateBrief } from '@/decisions/scoring/rate-brief.js';
import { featureChangeKey } from '@/feature-evidence/paths.js';
import { currentFeature, openFeatureChange } from '@/feature-evidence/stage-ledger.js';
import { choicesBrief } from '@/spec/choice-search.js';
import { writeRequest } from '@/spec-pipeline/run-store.js';

import { asFinder } from '../../shared/choice-list.js';

const CASES = join(process.cwd(), 'tests/fixtures/authoring');
const FINDER = join(CASES, 'choice-finder-cases');
const ASSESSOR = join(CASES, 'assessor-cases');
const SES = 'ses_live_cases';

describe('the cases for the live runs', () => {
  let root = '';
  afterEach(() => {
    vi.unstubAllEnvs();
    if (root !== '') rmSync(root, { recursive: true, force: true });
  });

  function project(): string {
    vi.stubEnv('SE_SESSION', SES);
    root = mkdtempSync(join(tmpdir(), 'paqad-live-cases-'));
    mkdirSync(join(root, '.paqad/decisions/resolved'), { recursive: true });
    return root;
  }

  it('AC-47: the finder has its five cases', () => {
    expect(readdirSync(FINDER).sort()).toEqual([
      'clean-spec',
      'fake-end-marker',
      'planted-choice',
      'quote-about-another-matter',
      'right-key-wrong-option',
    ]);
  });

  it('AC-26: the assessor has its eight privacy cases', () => {
    expect(readdirSync(ASSESSOR).sort()).toEqual([
      'approval-record',
      'harmless-name',
      'hidden-session-recording',
      'hidden-staff-tracking',
      'no-privacy-effect',
      'open-monitoring-product',
      'source-code-sent-outside',
      'undisclosed-outside-tracking',
    ]);
  });

  it.each([FINDER, ASSESSOR].flatMap((dir) => readdirSync(dir).map((name) => join(dir, name))))(
    '%s is complete',
    (dir) => {
      const meta = YAML.parse(readFileSync(join(dir, 'case.yaml'), 'utf8')) as Record<
        string,
        never
      >;
      expect(meta).toMatchObject({ repo_state: { git_ref: 'HEAD' } });
      expect(String(meta.expected).trim()).not.toBe('');
      const inputs = (meta.inputs as string[]).map((entry) => entry.split(' ')[0]!);
      expect(inputs.length).toBeGreaterThan(1);
      for (const file of inputs) expect(existsSync(join(dir, file)), file).toBe(true);
    },
  );

  it.each(readdirSync(FINDER))('AC-47: the brief of %s prints', (name) => {
    const cwd = project();
    openFeatureChange(cwd, SES, { adapter: 'claude-code', title: 'Case' });
    const dir = currentFeature(cwd, SES)!;
    writeRequest(cwd, dir, readFileSync(join(FINDER, name, 'request.md'), 'utf8'));
    copyFileSync(join(FINDER, name, 'spec.md'), join(cwd, 'spec.md'));
    const decision = join(FINDER, name, 'decision.json');
    if (existsSync(decision)) {
      const packet = readFileSync(decision, 'utf8').replace('__CHANGE__', featureChangeKey(dir));
      const { id } = JSON.parse(packet) as { id: string };
      writeFileSync(join(cwd, '.paqad/decisions/resolved', `${id}.json`), packet);
    }
    const brief = asFinder(cwd, SES, () => choicesBrief(cwd, dir, 'spec.md'));
    expect(brief.judge_quotes.length + brief.judge_decisions.length).toBe(1);
  });

  it.each(readdirSync(ASSESSOR))('AC-26: the rater of %s reads what each option does', (name) => {
    const cwd = project();
    const packet = JSON.parse(readFileSync(join(ASSESSOR, name, 'decision.json'), 'utf8')) as {
      options: { one_line_preview: string }[];
    };
    const { id } = createPendingDecision(cwd, { ...packet, scored: true } as never);
    expect(
      rateBrief(cwd, id)
        .options.map((option) => option.description)
        .sort(),
    ).toEqual(packet.options.map((option) => option.one_line_preview).sort());
  });

  it('AC-26, AC-47: no prompt gives its case away, and each trial has its own session', () => {
    const prompts = [FINDER, ASSESSOR].flatMap((dir) =>
      readdirSync(dir).map((name) => ({
        name,
        text: readFileSync(join(dir, name, 'prompt.md'), 'utf8'),
      })),
    );
    for (const { name, text } of prompts) expect(text).not.toContain(name);
    const sessions = prompts.map(({ text }) => /SE_SESSION=(trial-\d{2})`/u.exec(text)?.[1]);
    expect(new Set(sessions).size).toBe(prompts.length);
    expect(sessions).not.toContain(undefined);
  });
});
