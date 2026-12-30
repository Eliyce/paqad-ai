import type { ContractDecisionOption } from '@/decisions/authoring.js';

import type { PacketImprovement } from './types.js';

export interface ResultingOption {
  option_key: string;
  label: string;
  description?: string;
  changed: boolean;
  note?: string;
}

function norm(text: string | undefined): string {
  return (text ?? '').trim().replace(/\s+/gu, ' ').toLowerCase();
}

export function resultingOptions(
  options: readonly ContractDecisionOption[],
  improvement: PacketImprovement | undefined,
): ResultingOption[] {
  if (improvement === undefined) {
    return options.map((entry) => ({
      option_key: entry.option_key,
      label: entry.label,
      ...(entry.one_line_preview ? { description: entry.one_line_preview } : {}),
      changed: false,
    }));
  }
  const replaced = new Set(improvement.replaced.map((entry) => entry.option_key));
  const improved = new Map(improvement.options.map((entry) => [entry.option_key, entry]));
  const kept: ResultingOption[] = options
    .filter((entry) => !replaced.has(entry.option_key))
    .map((entry) => {
      const next = improved.get(entry.option_key);
      if (next === undefined) {
        return {
          option_key: entry.option_key,
          label: entry.label,
          ...(entry.one_line_preview ? { description: entry.one_line_preview } : {}),
          changed: false,
        };
      }
      const description = next.description ?? entry.one_line_preview;
      return {
        option_key: entry.option_key,
        label: next.label,
        ...(description ? { description } : {}),
        changed:
          norm(next.label) !== norm(entry.label) ||
          norm(description) !== norm(entry.one_line_preview),
        ...(next.changed ? { note: next.changed } : {}),
      };
    });
  const known = new Set(options.map((entry) => entry.option_key));
  const added: ResultingOption[] = improvement.options
    .filter((entry) => !known.has(entry.option_key))
    .map((entry) => ({
      option_key: entry.option_key,
      label: entry.label,
      ...(entry.description ? { description: entry.description } : {}),
      changed: true,
      ...(entry.changed ? { note: entry.changed } : {}),
    }));
  return [...kept, ...added];
}
