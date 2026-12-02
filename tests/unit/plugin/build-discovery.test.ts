import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

import {
  BuildDiscoveryError,
  copyGeneratedSkills,
  findPython,
  HAND_WRITTEN_SKILLS,
} from '../../../scripts/build-discovery.mjs';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const SCRIPT = join(repoRoot, 'scripts', 'build-discovery.mjs');
const SKILLS_DIR = join(repoRoot, 'runtime', 'claude-plugin', 'skills');
const FORMER_NAMES = [
  'paqad-discover',
  'paqad-ask',
  'paqad-get-connected',
  'paqad-understand-idea',
  'paqad-ground-in-project',
  'paqad-shape-idea',
  'paqad-decide-together',
  'paqad-write-tickets',
  'paqad-check-tickets',
  'paqad-post-tickets',
  'paqad-refine-ticket',
  'paqad-size-work',
  'paqad-plan-sprint',
];
const dirs: string[] = [];

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function write(root: string, rel: string, text = 'x'): void {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
}

function snapshot(root: string): Record<string, string> {
  const files: Record<string, string> = {};
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else files[full.slice(root.length + 1).replace(/\\/g, '/')] = readFileSync(full, 'utf8');
    }
  };
  walk(root);
  return files;
}

function generatedSkills(): string[] {
  return readdirSync(SKILLS_DIR).filter(
    (name) => !HAND_WRITTEN_SKILLS.includes(name) && statSync(join(SKILLS_DIR, name)).isDirectory(),
  );
}

describe('scripts/build-discovery.mjs', () => {
  it('AC-14: without Python 3.9 on PATH it prints one line, exits 1 and leaves the skills alone', () => {
    const before = snapshot(SKILLS_DIR);
    const emptyPath = tempDir('paqad-no-python-');
    const result = spawnSync(process.execPath, [SCRIPT], {
      cwd: repoRoot,
      encoding: 'utf8',
      env: { ...process.env, PATH: emptyPath, Path: emptyPath },
    });
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toBe(
      '[paqad] pnpm build:discovery needs Python 3.9 or newer as python3 or python on PATH; found none.\n',
    );
    expect(snapshot(SKILLS_DIR)).toEqual(before);
  });

  it.skipIf(process.platform === 'win32')(
    'AC-14: an old python3 on PATH is named in the one-line failure',
    () => {
      const before = snapshot(SKILLS_DIR);
      const bin = tempDir('paqad-old-python-');
      write(bin, 'python3', '#!/bin/sh\necho 3.8.10\n');
      chmodSync(join(bin, 'python3'), 0o755);
      const result = spawnSync(process.execPath, [SCRIPT], {
        cwd: repoRoot,
        encoding: 'utf8',
        env: { ...process.env, PATH: bin },
      });
      expect(result.status).toBe(1);
      expect(result.stderr).toBe(
        '[paqad] pnpm build:discovery needs Python 3.9 or newer as python3 or python on PATH; found python3 3.8.10.\n',
      );
      expect(snapshot(SKILLS_DIR)).toEqual(before);
    },
  );

  it('AC-14: picks python3 first, falls back to python, and rejects Python 2 and 3.8', () => {
    expect(findPython((command) => (command === 'python3' ? '3.9.0' : '3.12.1'))).toEqual({
      command: 'python3',
      version: '3.9.0',
    });
    expect(findPython((command) => (command === 'python3' ? null : '3.11.4'))).toEqual({
      command: 'python',
      version: '3.11.4',
    });
    expect(() =>
      findPython((command) => (command === 'python3' ? '3.8.18' : '2.7.18')),
    ).toThrowError(
      new BuildDiscoveryError(
        'pnpm build:discovery needs Python 3.9 or newer as python3 or python on PATH; found python3 3.8.18, python 2.7.18.',
      ),
    );
    expect(() => findPython(() => 'not a version')).toThrow(BuildDiscoveryError);
  });

  it('AC-15: a generated skill named like a hand-written one fails and overwrites nothing', () => {
    const built = tempDir('paqad-built-');
    const skills = tempDir('paqad-skills-');
    write(built, 'start/SKILL.md', 'new start');
    write(built, 'join/SKILL.md', 'generated join');
    write(skills, 'join/SKILL.md', 'hand-written join');
    write(skills, 'start/SKILL.md', 'old start');
    const before = snapshot(skills);
    expect(() => copyGeneratedSkills({ builtSkillsDir: built, skillsDir: skills })).toThrow(
      /generated skill join clashes with the hand-written skill of the same name.*Nothing was overwritten\./,
    );
    expect(snapshot(skills)).toEqual(before);
  });

  it('replaces every generated folder, keeps the hand-written skills and skips caches', () => {
    const built = tempDir('paqad-built-');
    const skills = tempDir('paqad-skills-');
    write(built, 'start/SKILL.md', 'new start');
    write(built, 'ask/scripts/x.py', 'print(1)');
    write(built, 'ask/scripts/__pycache__/x.cpython-39.pyc', 'cache');
    write(built, 'ask/.DS_Store', 'junk');
    for (const name of HAND_WRITTEN_SKILLS) write(skills, `${name}/SKILL.md`, name);
    write(skills, 'removed-skill/SKILL.md', 'gone');
    write(skills, 'start/stale.md', 'stale');
    expect(copyGeneratedSkills({ builtSkillsDir: built, skillsDir: skills })).toEqual([
      'ask',
      'start',
    ]);
    expect(snapshot(skills)).toEqual({
      'ask/scripts/x.py': 'print(1)',
      'dashboard/SKILL.md': 'dashboard',
      'join/SKILL.md': 'join',
      'onboard/SKILL.md': 'onboard',
      'start/SKILL.md': 'new start',
    });
    expect(() =>
      copyGeneratedSkills({ builtSkillsDir: tempDir('paqad-empty-'), skillsDir: skills }),
    ).toThrow(BuildDiscoveryError);
  });

  it('AC-6: the paqad plugin build passes --target paqad with --host-labels keep', () => {
    const script = readFileSync(SCRIPT, 'utf8');
    expect(script).toMatch(/'--host-labels',\s+'keep',\s+'--target',\s+'paqad',/);
  });

  it('AC-55: the ci script runs every gate the checks stage records', () => {
    const { ci } = (
      JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')) as {
        scripts: Record<string, string>;
      }
    ).scripts;
    for (const gate of ['typecheck', 'lint', 'format:check', 'test:coverage', 'build']) {
      expect(ci, gate).toContain(`pnpm run ${gate}`);
    }
  });

  it('AC-30: neither the build nor the ci script runs the discovery build or Python', () => {
    const scripts = (
      JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')) as {
        scripts: Record<string, string>;
      }
    ).scripts;
    expect(scripts['build:discovery']).toBe('node scripts/build-discovery.mjs');
    for (const name of ['build', 'build:server', 'ci', 'release', 'prepublishOnly']) {
      expect(scripts[name], name).not.toMatch(/build:discovery|build-discovery|python/);
    }
  });
});

describe('committed generated discovery skills', () => {
  it('AC-6: no former paqad- skill name appears and the front door is start', () => {
    const pattern = new RegExp(`(?<![\\w-])(?:${FORMER_NAMES.join('|')})(?![\\w-])`);
    const offenders: string[] = [];
    for (const name of generatedSkills()) {
      for (const [rel, text] of Object.entries(snapshot(join(SKILLS_DIR, name)))) {
        if (pattern.test(text)) offenders.push(`${name}/${rel}`);
      }
    }
    expect(offenders).toEqual([]);
    expect(generatedSkills()).toContain('start');
    expect(readFileSync(join(SKILLS_DIR, 'start', 'SKILL.md'), 'utf8')).toMatch(/^name: start$/m);
  });

  it('AC-7: every file a SKILL.md names ships inside its folder and nothing points at plugins/discovery', () => {
    expect(generatedSkills()).toHaveLength(15);
    for (const name of generatedSkills()) {
      const files = snapshot(join(SKILLS_DIR, name));
      const referenced = files['SKILL.md']!.match(/\b(?:references|scripts|assets)\/[\w.-]+\.\w+/g);
      for (const rel of new Set(referenced ?? [])) {
        expect(Object.keys(files), `${name} names ${rel}`).toContain(rel);
      }
      for (const [rel, text] of Object.entries(files)) {
        expect(text.includes('plugins/discovery/'), `${name}/${rel}`).toBe(false);
      }
    }
  });
});

describe('discovery build configuration', () => {
  const discoveryRoot = join(repoRoot, 'plugins', 'discovery');
  const chatPrefix = 'Chat and Claude Code: ';
  const chatCompatibility =
    'compatibility: "claude.ai chat, Cowork or Claude Code; reads project docs and code through a connector, uploaded files or the open folder"\n';
  const withoutLabels = (text: string) =>
    text.replace(chatCompatibility, '').replace(`description: "${chatPrefix}`, 'description: "');
  // The one owner-worded sentence that names a host on purpose (#930, C1).
  const hostSentence =
    'I need the repository open to copy its docs. Run this from Claude Code in the project folder.';

  it('AC-4: every host publishes the 15 short names from skills.yml, with the front door as start', () => {
    const skillsYml = readFileSync(join(discoveryRoot, 'build', 'skills.yml'), 'utf8');
    const published = [...skillsYml.matchAll(/^ {4}publish: (\S+)$/gm)].map((match) => match[1]);
    expect(published.sort()).toEqual([...generatedSkills()].sort());
    expect(published).toContain('start');
    expect(published.filter((name) => name!.startsWith('paqad'))).toEqual([]);
    expect(skillsYml).toMatch(/- name: front-door\n {4}publish: start\n/);
    for (const name of generatedSkills()) {
      expect(readFileSync(join(SKILLS_DIR, name, 'SKILL.md'), 'utf8')).toMatch(
        new RegExp(`^name: ${name}$`, 'm'),
      );
    }
  });

  it('AC-5: build.py takes --host-labels strip or keep and --version, and the version lives only in package.json', () => {
    const buildPy = readFileSync(join(discoveryRoot, 'build', 'build.py'), 'utf8');
    expect(buildPy).toContain('HOST_LABEL_MODES = ("strip", "keep")');
    expect(buildPy).toMatch(/"--host-labels",\s+choices=HOST_LABEL_MODES,\s+default="strip"/);
    expect(buildPy).toContain('"--version"');
    expect(buildPy).toContain('def read_package_version(source_root):');
    const skillsYml = readFileSync(join(discoveryRoot, 'build', 'skills.yml'), 'utf8');
    expect(skillsYml).not.toMatch(/^version:/m);
    expect(existsSync(join(discoveryRoot, 'build', 'bump_version.py'))).toBe(false);
    expect(existsSync(join(discoveryRoot, 'tests', 'scripts', 'test_bump_version.py'))).toBe(false);
  });

  it('AC-8: the generated Claude skills carry no version, so a version bump leaves them unchanged', () => {
    const version = (
      JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')) as { version: string }
    ).version;
    for (const name of generatedSkills()) {
      for (const [rel, text] of Object.entries(snapshot(join(SKILLS_DIR, name)))) {
        expect(text.includes(version), `${name}/${rel}`).toBe(false);
      }
    }
  });

  it('AC-32: removing exactly the two labels leaves no vendor name in any discovery SKILL.md', () => {
    const vendor = /claude|chatgpt|codex|anthropic|openai/i;
    for (const name of generatedSkills()) {
      const text = readFileSync(join(SKILLS_DIR, name, 'SKILL.md'), 'utf8');
      expect(text, name).toContain(chatCompatibility);
      expect(text, name).toContain(`description: "${chatPrefix}`);
      const stripped = withoutLabels(text);
      expect(text.length - stripped.length, name).toBe(
        chatPrefix.length + chatCompatibility.length,
      );
      expect(vendor.test(stripped.split(hostSentence).join('')), name).toBe(false);
    }
  });
});

describe('generated discovery skills after tracker grounding', () => {
  const SOURCE = join(repoRoot, 'plugins', 'discovery');
  const SOURCE_NAMES: Record<string, string> = {
    discover: 'product-discovery',
    ask: 'ask-project',
    start: 'front-door',
  };
  const generated = readdirSync(SKILLS_DIR).filter(
    (name) => !HAND_WRITTEN_SKILLS.includes(name) && statSync(join(SKILLS_DIR, name)).isDirectory(),
  );
  const flat = (path: string): string => readFileSync(path, 'utf8').split(/\s+/u).join(' ');

  it('AC-44: every shared reference, asset and script matches its source byte for byte', () => {
    expect(generated).toHaveLength(15);
    const drift: string[] = [];
    for (const skill of generated) {
      const source = join(SOURCE, 'skills', SOURCE_NAMES[skill] ?? skill);
      for (const part of ['references', 'assets', 'scripts']) {
        const dir = join(SKILLS_DIR, skill, part);
        if (!existsSync(dir)) continue;
        for (const file of readdirSync(dir)) {
          if (statSync(join(dir, file)).isDirectory()) continue;
          const own = join(source, part, file);
          if (part === 'references' && existsSync(own)) continue;
          const from = existsSync(own) ? own : join(SOURCE, 'shared', part, file);
          if (!existsSync(from) || !readFileSync(from).equals(readFileSync(join(dir, file)))) {
            drift.push(`${skill}/${part}/${file}`);
          }
        }
      }
    }
    expect(drift).toEqual([]);
  });

  it('AC-34: the word-for-word sentences and the epic question are in the generated copies', () => {
    const connected = flat(join(SKILLS_DIR, 'get-connected', 'SKILL.md'));
    expect(connected).toContain(
      "No repository is connected, so I'll work from the tickets in your tracker. Tickets show what was planned or asked for, not what is built.",
    );
    expect(connected).toContain(
      "I can't read a repository or the tracker from here, so there is nothing to ground this on. Attach the repository or its docs folder, or switch on the tracker connector, and I'll carry on.",
    );
    const decide = flat(join(SKILLS_DIR, 'decide-together', 'SKILL.md'));
    expect(decide).toContain('Where should these tickets go?');
    expect(decide).toContain(
      "I can't read the tracker from here, so I can't check that epic. I'll draft a new epic instead, or you can connect the tracker and pick one.",
    );
  });

  it('AC-15: each generated copy of the tracker reference holds the limits and the never-read list (#930 AC-10: every listed project)', () => {
    const holders = generated.filter((skill) =>
      existsSync(join(SKILLS_DIR, skill, 'references', 'ground-from-tracker.md')),
    );
    expect(holders.sort()).toEqual([
      'check-tickets',
      'decide-together',
      'discover',
      'get-connected',
      'ground-in-project',
      'shape-idea',
    ]);
    for (const skill of holders) {
      const text = flat(join(SKILLS_DIR, skill, 'references', 'ground-from-tracker.md'));
      for (const phrase of [
        'at most 25',
        'at most 10',
        'key, type, summary, description, status, parent, labels, last updated',
        "comments, attachments, work logs, people's names (assignee, reporter), projects not listed for the system",
        '`setup.project_key`, then each of `setup.project_keys`',
        'I looked at the 25 closest tickets',
      ]) {
        expect(text, `${skill}: ${phrase}`).toContain(phrase);
      }
    }
  });

  it('AC-39: all fifteen generated voice copies carry the language rule', () => {
    for (const skill of generated) {
      expect(flat(join(SKILLS_DIR, skill, 'references', 'voice.md')), skill).toContain(
        'Reply in the language the person writes in, and follow them if they switch.',
      );
    }
  });
});

describe('generated discovery skills after the Systems list and copy-docs (#930)', () => {
  const flat = (path: string): string => readFileSync(path, 'utf8').split(/\s+/u).join(' ');
  const A2 =
    "I can't read the {kind} links for {system} because no {kind} connector is switched on. Switch it on and I'll include them.";
  const A3 =
    "Your systems list isn't valid JSON, so I'm ignoring it for now. Paste it again in Settings and I'll use it next time.";
  const A4 =
    "Here's your updated systems list. Paste it into Settings (or your Project instructions) so I don't ask again.";
  const C1 =
    'I need the repository open to copy its docs. Run this from Claude Code in the project folder.';
  const C5 =
    'Copied from the {repo} repository, {path}, on {date} at version {short commit}. Edit the docs in the repository, not here.';
  const D =
    "No repository is connected, so I'll work from the docs copied to {store} on {date}. They may be behind the code.";

  it('AC-1 AC-6 AC-12: get-connected reads the setting, asks no source question once the system is known and carries the sentences', () => {
    const connected = flat(join(SKILLS_DIR, 'get-connected', 'SKILL.md'));
    expect(connected).toContain('${user_config.systems}');
    expect(connected).toContain('ask nothing about systems, boards, spaces or links');
    expect(connected).toContain(D);
    for (const skill of ['get-connected', 'ground-in-project', 'discover', 'copy-docs']) {
      const systems = flat(join(SKILLS_DIR, skill, 'references', 'systems.md'));
      for (const sentence of [A2, A3, A4]) expect(systems, skill).toContain(sentence);
    }
  });

  it('AC-11 AC-13 AC-14: every copy of the doc-store reference holds the totals and the never-read list', () => {
    for (const skill of ['get-connected', 'ground-in-project', 'discover']) {
      const text = flat(join(SKILLS_DIR, skill, 'references', 'ground-from-doc-stores.md'));
      for (const phrase of [
        'at most 10 for the whole run, across every doc link of the system',
        "| Never read | comments, attachments, people's names, pages outside the listed links |",
        'never starts a copy and never counts as the person',
        D,
      ]) {
        expect(text, `${skill}: ${phrase}`).toContain(phrase);
      }
    }
  });

  it('AC-19 AC-25: copy-docs is generated with its sentence, copy line and scripts, and the front door routes to it', () => {
    const copy = flat(join(SKILLS_DIR, 'copy-docs', 'SKILL.md'));
    expect(copy).toMatch(/^--- name: copy-docs /u);
    expect(copy).toContain(C1);
    expect(copy).toContain(C5);
    expect(copy).toContain('${user_config.systems}');
    for (const script of ['plan_copy.py', 'systems.py', 'docs_stamp.py', 'check_readback.py']) {
      expect(existsSync(join(SKILLS_DIR, 'copy-docs', 'scripts', script)), script).toBe(true);
    }
    expect(flat(join(SKILLS_DIR, 'start', 'SKILL.md'))).toContain(
      '| Copy the module docs to a doc store (Confluence, SharePoint or Google Drive) | copy-docs |',
    );
  });
});
