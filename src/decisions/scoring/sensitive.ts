import { isSensitivePath } from '@/planning/slicing.js';

import { PRIVACY_LENSES, lensByNumber } from './lenses.js';
import type { PacketScores, PacketSensitive, UndoClass } from './types.js';

export const SENSITIVE_ROWS = [
  'agent-power',
  'personal-data',
  'quality-bar',
  'sensitive-code',
  'cannot-undo',
  'spends-money',
  'weakens-security',
  'flagged',
] as const;
export type SensitiveRow = (typeof SENSITIVE_ROWS)[number];

const AGENT_POWER_CATEGORIES = [
  'authoring.agent_permission',
  'authoring.override',
  'authoring.risky_script',
];
const PERSONAL_DATA_CATEGORIES = ['analytics.pii_consent'];
const QUALITY_BAR_CATEGORIES = ['quality.ratchet_exception', 'delivery.ci_red', 'rules.proposal'];
const IRREVERSIBLE_PLAN_FLAGS = ['data-migration', 'schema-change', 'breaking-change'];
const MONEY_CHECKS = ['4.1', '12.4', '14.3'];
const SECURITY_LENSES = [8, 9, 12, ...PRIVACY_LENSES];

export interface SensitiveInput {
  category: string;
  paths?: readonly string[];
  planFlags?: readonly string[];
  undoClass?: UndoClass;
  scores?: PacketScores;
  pickedKey?: string;
  flags?: readonly string[];
}

function mustFailed(scores: PacketScores, optionKey: string): boolean {
  const option = scores[optionKey];
  if (!option) return false;
  return option.lenses.some((entry) => {
    if (!entry.applicable || !SECURITY_LENSES.includes(entry.lens)) return false;
    const lens = lensByNumber(entry.lens);
    return lens?.checks.some((check, index) => check.must && entry.answers[index] !== 'yes');
  });
}

function notYes(scores: PacketScores, optionKey: string, checkId: string): boolean {
  const option = scores[optionKey];
  if (!option) return false;
  const [lensNumber, position] = checkId.split('.').map(Number);
  const entry = option.lenses.find((item) => item.lens === lensNumber);
  if (!entry || !entry.applicable) return false;
  return entry.answers[position - 1] !== 'yes';
}

export function sensitiveRowsFor(input: SensitiveInput): SensitiveRow[] {
  const rows: SensitiveRow[] = [];
  if (AGENT_POWER_CATEGORIES.includes(input.category)) rows.push('agent-power');
  if (PERSONAL_DATA_CATEGORIES.includes(input.category)) rows.push('personal-data');
  if (QUALITY_BAR_CATEGORIES.includes(input.category)) rows.push('quality-bar');
  if ((input.paths ?? []).some((path) => isSensitivePath(path))) rows.push('sensitive-code');
  const irreversible = (input.planFlags ?? []).some((flag) =>
    IRREVERSIBLE_PLAN_FLAGS.includes(flag),
  );
  if (irreversible || input.undoClass === 'cannot') rows.push('cannot-undo');
  const { scores, pickedKey } = input;
  if (scores && pickedKey && MONEY_CHECKS.some((id) => notYes(scores, pickedKey, id))) {
    rows.push('spends-money');
  }
  const keys = scores ? Object.keys(scores) : [];
  if (scores && keys.length > 0 && keys.every((key) => mustFailed(scores, key))) {
    rows.push('weakens-security');
  }
  if ((input.flags ?? []).length > 0) rows.push('flagged');
  return rows;
}

export function mergeFlags(existing: readonly string[], raised: readonly string[]): string[] {
  return [
    ...new Set([...existing, ...raised.map((flag) => flag.trim()).filter((flag) => flag !== '')]),
  ];
}

export function evaluateSensitive(
  input: SensitiveInput,
  previous?: PacketSensitive,
): PacketSensitive {
  const flags = mergeFlags(previous?.flags ?? [], input.flags ?? []);
  const rows = sensitiveRowsFor({ ...input, flags });
  const merged = [...new Set([...(previous?.rows ?? []), ...rows])];
  return { sensitive: merged.length > 0 || previous?.sensitive === true, rows: merged, flags };
}
