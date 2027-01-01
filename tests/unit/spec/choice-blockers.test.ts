import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createPendingDecision, resolvePendingDecision } from '@/decisions/authoring.js';
import { overruleDecision } from '@/decisions/overrule.js';
import { choiceBlockers } from '@/spec/choice-blockers.js';
import { readChoiceFacts } from '@/spec/choice-facts.js';
import { extractChoices } from '@/spec/spec-choices.js';
import { REQUEST_NOT_SAVED, writeRequest } from '@/spec-pipeline/run-store.js';

import { searchFacts } from '../../shared/choice-list.js';

const DIR = 'drafts-01JABCDEFGHJKMNPQRSTVWXYZ0';

describe('choiceBlockers', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'paqad-choice-blockers-'));
    mkdirSync(join(root, 'docs/instructions/rules'), { recursive: true });
    writeFileSync(
      join(root, 'docs/instructions/rules/words.md'),
      '# Words\n\n- Files MUST be UTF-8. <!-- @rule RL-54cd -->\n',
    );
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  function decision(title = 'Where are drafts kept?'): string {
    return createPendingDecision(root, {
      category: 'architecture-path',
      title,
      context: 'Drafts need a home.',
      options: [
        { option_key: 'db', label: 'Database' },
        { option_key: 'file', label: 'File' },
      ],
    }).id;
  }

  function blockers(...lines: string[]): string[] {
    const choices = extractChoices(lines.join('\n'));
    return choiceBlockers(choices, readChoiceFacts(root, DIR, choices, searchFacts()));
  }

  it('AC-36: accepts an answered decision, a true quote, a known rule or the no-choice line', () => {
    const id = decision();
    resolvePendingDecision(root, id, 'db');
    writeRequest(root, DIR, 'Keep drafts.\r\nNever  lose one.\n');
    expect(
      blockers(
        `CH-1: Drafts are in the database. Source: ${id}, db.`,
        'CH-2: Drafts stay. Source: request, "Keep drafts. Never lose one."',
        'CH-3: Files are UTF-8. Source: RL-54CD.',
      ),
    ).toEqual([]);
    expect(blockers('No choices: only words change')).toEqual([]);
  });

  it('AC-36: gives each problem its own line', () => {
    writeRequest(root, DIR, 'Keep drafts.');
    const open = decision();
    const answered = decision('Which colour has the button?');
    resolvePendingDecision(root, answered, 'db');
    const ai = decision('Who may print invoices?');
    resolvePendingDecision(root, ai, 'db', 'Best rated.', {
      decidedBy: { kind: 'ai', agent: 'paqad-auto' },
    });
    const { id: next } = overruleDecision(root, ai, 'file', 'I prefer files.');
    const unknown = 'D-01JAAAAAAAAAAAAAAAAAAAAAAA';
    const found = blockers(
      'CH-1: Drafts expire.',
      `CH-2: Unknown. Source: ${unknown}, db.`,
      `CH-3: Open. Source: ${open}, db.`,
      `CH-4: Overruled. Source: ${ai}, db.`,
      `CH-5: Wrong key. Source: ${answered}, file.`,
      `CH-6: No key. Source: ${answered}.`,
      'CH-7: Wrong quote. Source: request, "Delete drafts".',
      'CH-8: Wrong rule. Source: RL-aaaa.',
      'CH-8: Same number. Source: RL-54cd.',
      'No choices: none',
    );
    const expected = [
      '"No choices:" line. Keep one of them.',
      'CH-8 is used for two choices',
      'CH-1 has no source',
      `CH-2 names ${unknown}, but there is no such decision`,
      `CH-3 names ${open}, which is not answered yet`,
      `CH-4 names ${ai}, which was overruled by ${next}`,
      `CH-5 says ${answered} chose "file", but it was answered with "db"`,
      `CH-6 names ${answered} without its option. Add the chosen option key: db`,
      'CH-7 quotes "Delete drafts", but these words are not in the saved request',
      'CH-8 names the rule RL-aaaa, but this project has no such rule',
    ];
    expect(found).toHaveLength(expected.length);
    expected.forEach((text, index) => expect(found[index]).toContain(text));
  });

  it('AC-37: says that no request text was saved and how to save it', () => {
    expect(blockers('CH-1: Drafts stay. Source: request, "Keep drafts".')).toEqual([
      `CH-1 quotes the request. ${REQUEST_NOT_SAVED}`,
    ]);
  });

  it('AC-39: names every line to add and the command to save the request', () => {
    const [message, ...rest] = blockers('- FR-1: Drafts are kept.');
    expect(rest).toEqual([]);
    for (const part of ['CH-1:', 'Source: D-', 'Source: request,', 'Source: RL-', 'No choices:']) {
      expect(message).toContain(part);
    }
    expect(message).toContain(REQUEST_NOT_SAVED);
    expect(message).toContain('Run the search.');
  });
});
