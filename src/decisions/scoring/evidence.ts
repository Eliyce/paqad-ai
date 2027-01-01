import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

import { PATHS } from '@/core/constants/paths.js';

import { ScoringRefusal } from './score.js';
import type { EvidencePointer } from './types.js';

export const EVIDENCE_FIELD_MAX = 200;
export const SEARCH_FILE_LIMIT = 4000;
export const SEARCH_FILE_BYTES = 1_000_000;

const SKIPPED_DIRS = new Set(['node_modules', '.git', '.paqad', 'dist', 'coverage', '.next']);
function isHiddenCharacter(code: number): boolean {
  return (
    code <= 0x1f ||
    (code >= 0x7f && code <= 0x9f) ||
    (code >= 0x200b && code <= 0x200f) ||
    (code >= 0x202a && code <= 0x202e) ||
    (code >= 0x2060 && code <= 0x2069) ||
    (code >= 0xe0000 && code <= 0xe007f) ||
    code === 0xad ||
    code === 0xfeff
  );
}

export function replaceHidden(text: string, replacement: string): string {
  return Array.from(text, (char) =>
    isHiddenCharacter(char.codePointAt(0) ?? 0) ? replacement : char,
  ).join('');
}

export function sanitizeAgentText(text: string): string {
  return replaceHidden(String(text), ' ')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/(^|\s)#{1,6}\s+/g, '$1')
    .replace(/(^|\s)>\s+/g, '$1')
    .replace(/[`*_~|]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

const POINTER_KEYS: Record<EvidencePointer['kind'], readonly string[]> = {
  file: ['kind', 'path', 'line'],
  rule: ['kind', 'rule_id'],
  doc: ['kind', 'path', 'section'],
  decision: ['kind', 'decision_id'],
  nothing_found: ['kind', 'search', 'scope'],
};

export function cleanPointer(field: string, raw: unknown): EvidencePointer {
  if (typeof raw !== 'object' || raw === null) {
    throw new ScoringRefusal(
      `${field} must be a pointer: a file and line, a rule, a doc section or an earlier decision.`,
    );
  }
  const value = raw as Record<string, unknown>;
  const kind = value.kind as EvidencePointer['kind'];
  const allowed = POINTER_KEYS[kind];
  if (allowed === undefined) {
    throw new ScoringRefusal(`${field}.kind must be file, rule, doc, decision or nothing_found.`);
  }
  const extra = Object.keys(value).filter((key) => !allowed.includes(key));
  if (extra.length > 0) {
    throw new ScoringRefusal(
      `${field} carries ${extra.join(', ')}. Evidence is a pointer, never a body: give the place, not the text.`,
    );
  }
  const clean: Record<string, unknown> = { kind };
  for (const key of allowed.filter((entry) => entry !== 'kind')) {
    const item = value[key];
    if (item === undefined) continue;
    if (key === 'line') {
      if (typeof item !== 'number' || !Number.isInteger(item) || item < 1) {
        throw new ScoringRefusal(`${field}.line must be a whole number, 1 or more.`);
      }
      clean[key] = item;
      continue;
    }
    if (typeof item !== 'string' || item.trim() === '') {
      throw new ScoringRefusal(`${field}.${key} must be text.`);
    }
    const text =
      key === 'path' || key === 'scope' ? replaceHidden(item, '').trim() : sanitizeAgentText(item);
    if (text.length > EVIDENCE_FIELD_MAX) {
      throw new ScoringRefusal(
        `${field}.${key} is ${text.length} characters. A pointer field is at most ${EVIDENCE_FIELD_MAX}.`,
      );
    }
    clean[key] = text;
  }
  const required = allowed.filter(
    (entry) => entry !== 'kind' && entry !== 'line' && entry !== 'scope',
  );
  for (const key of required) {
    if (clean[key] === undefined) throw new ScoringRefusal(`${field}.${key} is missing.`);
  }
  return clean as unknown as EvidencePointer;
}

function insideProject(projectRoot: string, path: string): string | null {
  if (isAbsolute(path)) return null;
  const root = resolve(projectRoot);
  const full = resolve(root, path);
  const rel = relative(root, full);
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) return null;
  if (!existsSync(full)) return full;
  try {
    const real = realpathSync(full);
    const realRoot = realpathSync(root);
    return real === realRoot || real.startsWith(realRoot + sep) ? full : null;
  } catch {
    return null;
  }
}

function readLines(full: string): string[] | null {
  try {
    return readFileSync(full, 'utf8').split('\n');
  } catch {
    return null;
  }
}

function isFileAt(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function headingSlug(heading: string): string {
  return heading
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-');
}

function docHasSection(lines: string[], section: string): boolean {
  const wanted = section
    .trim()
    .replace(/^#+\s*/, '')
    .toLowerCase();
  const wantedSlug = headingSlug(wanted);
  return lines.some((line) => {
    const match = /^#{1,6}\s+(.*?)\s*#*\s*$/.exec(line);
    if (!match) return false;
    const heading = match[1].toLowerCase();
    return heading === wanted || headingSlug(heading) === wantedSlug;
  });
}

function ruleExists(projectRoot: string, ruleId: string): boolean {
  const compiled = join(projectRoot, PATHS.COMPILED_RULES);
  let text: string | null = null;
  try {
    text = readFileSync(compiled, 'utf8');
  } catch {}
  if (text !== null) {
    try {
      const parsed = JSON.parse(text) as { rules?: { rule_id?: string }[] };
      if (parsed.rules?.some((rule) => rule.rule_id === ruleId)) return true;
    } catch {
      return false;
    }
  }
  return searchText(projectRoot, PATHS.RULES_DIR, ruleId, 600) !== null;
}

function decisionExists(projectRoot: string, id: string): boolean {
  if (!/^D-[0-9A-Za-z]+$/.test(id)) return false;
  return [PATHS.DECISIONS_PENDING_DIR, PATHS.DECISIONS_RESOLVED_DIR].some((dir) =>
    existsSync(join(projectRoot, dir, `${id}.json`)),
  );
}

function walk(root: string, dir: string, found: string[], limit: number): void {
  if (found.length >= limit) return;
  let entries: string[];
  try {
    entries = readdirSync(join(root, dir)).sort();
  } catch {
    return;
  }
  for (const name of entries) {
    if (found.length >= limit) return;
    if (SKIPPED_DIRS.has(name)) continue;
    const rel = dir === '' ? name : `${dir}/${name}`;
    let stats;
    try {
      stats = statSync(join(root, rel));
    } catch {
      continue;
    }
    if (stats.isDirectory()) walk(root, rel, found, limit);
    else if (stats.isFile() && stats.size <= SEARCH_FILE_BYTES) found.push(rel);
  }
}

export function searchText(
  projectRoot: string,
  scope: string,
  needle: string,
  fileLimit = SEARCH_FILE_LIMIT,
): { path: string; line: number } | null {
  const base = scope === '' || scope === '.' ? '' : scope.replace(/\/+$/, '');
  const full = insideProject(projectRoot, base === '' ? '.' : base) ?? null;
  if (base !== '' && full === null) return null;
  const files: string[] = [];
  if (base !== '' && isFileAt(join(projectRoot, base))) {
    files.push(base);
  } else {
    walk(projectRoot, base, files, fileLimit);
  }
  for (const file of files) {
    const lines = readLines(join(projectRoot, file));
    if (lines === null) continue;
    const index = lines.findIndex((line) => line.includes(needle));
    if (index >= 0) return { path: file, line: index + 1 };
  }
  return null;
}

export function evidenceProblem(projectRoot: string, pointer: EvidencePointer): string | null {
  switch (pointer.kind) {
    case 'file': {
      const full = insideProject(projectRoot, pointer.path);
      if (full === null) return `${pointer.path} is not a path inside the project.`;
      const lines = readLines(full);
      if (lines === null) return `${pointer.path} does not exist.`;
      if (pointer.line !== undefined && pointer.line > lines.length) {
        return `${pointer.path} has ${lines.length} lines, so line ${pointer.line} does not exist.`;
      }
      return null;
    }
    case 'rule':
      return ruleExists(projectRoot, pointer.rule_id)
        ? null
        : `Rule ${pointer.rule_id} does not exist.`;
    case 'doc': {
      const full = insideProject(projectRoot, pointer.path);
      const lines = full === null ? null : readLines(full);
      if (lines === null) return `${pointer.path} does not exist.`;
      return docHasSection(lines, pointer.section)
        ? null
        : `${pointer.path} has no section "${pointer.section}".`;
    }
    case 'decision':
      return decisionExists(projectRoot, pointer.decision_id)
        ? null
        : `Decision ${pointer.decision_id} does not exist.`;
    case 'nothing_found': {
      const hit = searchText(projectRoot, pointer.scope ?? '.', pointer.search);
      return hit === null
        ? null
        : `Nothing found was claimed for "${pointer.search}", and the search finds it at ${hit.path}:${hit.line}.`;
    }
  }
}

export function checkEvidence(projectRoot: string, field: string, raw: unknown): EvidencePointer {
  const pointer = cleanPointer(field, raw);
  const problem = evidenceProblem(projectRoot, pointer);
  if (problem !== null) throw new ScoringRefusal(`${field}: ${problem}`);
  return pointer;
}
