import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createDecisionCommand as createCli } from '@/cli/commands/decision.js';
import {
  createPendingDecision,
  readContractDecisions,
  resolvePendingDecision,
} from '@/decisions/authoring.js';
import {
  createDecisionCommand,
  planChoiceErrors,
  planDecisionErrors,
} from '@/feature-evidence/plan-choices.js';

const HOSTILE = [
  `It's "quoted" text`,
  'Run $(touch hacked) now',
  'Use `touch hacked` here',
  'First line\nrm -rf nothing',
  'Colour \u001b[31mred\u001b[0m and \u202ehidden',
  '--category=bogus',
  '-x; touch hacked && echo $HOME',
];

describe('the command for a choice that quotes the request', () => {
  it('AC-83: leaves the quote out, because the decision file is shared', () => {
    const command = createDecisionCommand('A list shows. Source: request, "a list of drafts"');
    expect(command).toContain("--title='A list shows.'");
    expect(command).not.toContain('a list of drafts');
  });
});

describe('planDecisionErrors', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'paqad-plan-choices-'));
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  function shellArgs(command: string): string[] {
    const bin = join(root, 'bin');
    mkdirSync(bin, { recursive: true });
    const stub = join(bin, 'paqad-ai');
    writeFileSync(stub, '#!/bin/sh\nprintf "%s\\0" "$@"\n');
    chmodSync(stub, 0o755);
    const out = execFileSync('/bin/sh', ['-c', command], {
      cwd: root,
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
      encoding: 'utf8',
    });
    return out.split('\0').slice(0, -1);
  }

  function newDecision(): string {
    return createPendingDecision(root, {
      category: 'architecture-path',
      title: 'Where are drafts kept?',
      context: 'Drafts need a home.',
      options: [
        { option_key: 'db', label: 'Database' },
        { option_key: 'file', label: 'File' },
      ],
    }).id;
  }

  it('AC-34: accepts the ids of an open and an answered decision', () => {
    const open = newDecision();
    const answered = newDecision();
    resolvePendingDecision(root, answered, 'db');
    expect(planDecisionErrors(root, [open, answered])).toEqual([]);
    expect(planDecisionErrors(root, undefined)).toEqual([]);
  });

  it('AC-34: gives one line and one command for each entry that is not a decision', () => {
    const unknown = 'D-01JAAAAAAAAAAAAAAAAAAAAAAA';
    const errors = planDecisionErrors(root, [
      'Drafts are kept in a file',
      unknown,
      { question: 'Who may read drafts?', options: ['Everyone', { label: 'Only the author' }] },
      7,
    ]);
    expect(errors).toHaveLength(4);
    for (const error of errors) expect(error).toContain('paqad-ai decision create');
    expect(errors[0]).toContain('"Drafts are kept in a file"');
    expect(errors[1]).toContain(`names ${unknown}`);
    expect(errors[2]).toContain("--option='only-the-author=Only the author'");
    expect(planDecisionErrors(root, 'one')).toEqual([
      '"decisions" must be a list of decision ids.',
    ]);
  });

  it('AC-34: refuses a listed choice with no source or one that "decisions" does not hold', () => {
    const id = newDecision();
    const choices = [
      { choice: 'Drafts go in the database', source: `${id}, db` },
      { choice: 'Files are CSV', source: 'request, "export a CSV"' },
      { choice: 'Commands are quoted', source: 'RL-54cd' },
    ];
    expect(planChoiceErrors(choices, [id])).toEqual([]);
    expect(planChoiceErrors(undefined, [])).toEqual([]);

    const [other, ...rest] = planChoiceErrors(choices, []);
    expect(rest).toEqual([]);
    expect(other).toContain(`names ${id}, but "decisions" does not list it`);
    expect(other).toContain('paqad-ai decision create');

    const unsourced = planChoiceErrors([{ choice: 'Drafts expire' }, null, { source: 'me' }], []);
    expect(unsourced).toHaveLength(3);
    for (const error of unsourced) expect(error).toContain('has no source');
    expect(planChoiceErrors('x', [])).toHaveLength(1);
  });

  it.skipIf(process.platform === 'win32').each(HOSTILE)(
    'AC-35: the printed command makes one decision from %j',
    async (text) => {
      const args = shellArgs(
        createDecisionCommand({ question: text, options: [text, 'Other way'] }),
      );
      expect(args.slice(0, 2)).toEqual(['decision', 'create']);
      await createCli().parseAsync([...args.slice(1), '--project-root', root], { from: 'user' });

      const made = readContractDecisions(root);
      expect(made).toHaveLength(1);
      const packet = made[0]!.packet;
      expect(packet.category).toBe('intake.requirement');
      expect(packet.title).not.toMatch(/[\p{Cc}\u202e]/u);
      expect(packet.title.replace(/\s/gu, '')).toBe(text.replace(/[\p{Cc}\u202e\s]/gu, ''));
      expect(packet.options[0]!.label).toBe(packet.title);
      expect(existsSync(join(root, 'hacked'))).toBe(false);
    },
  );
});
