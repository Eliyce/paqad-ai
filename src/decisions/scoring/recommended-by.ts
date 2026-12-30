import { currentDisplayName } from '@/bundle/current.js';

export const TAG_MAX_CHARS = 12;

export function recommendedByLabel(name: string = currentDisplayName()): string {
  return `Recommended by ${name}`;
}

export function recommendedSuffix(name: string = currentDisplayName()): string {
  return `(${recommendedByLabel(name)})`;
}

export function smallTag(name: string = currentDisplayName()): string | null {
  return Array.from(name).length <= TAG_MAX_CHARS ? name : null;
}
