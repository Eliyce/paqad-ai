import { SECRET_PATTERNS } from '@/codebase-health/secret-patterns.js';

const EMAIL = /[^\s@<>"'()]+@[^\s@<>"'()]+\.[\p{L}]{2,}/gu;
const KNOWN_KEY = /\b(?:sk|pk|rk|ghp|gho|ghs|glpat|xox[abp])[-_][A-Za-z0-9_-]{16,}\b/gu;

export function maskPrivateText(text: string): string {
  const keys = SECRET_PATTERNS.map(
    ({ pattern }) => new RegExp(pattern.source, `${pattern.flags}g`),
  );
  return [...keys, KNOWN_KEY]
    .reduce((masked, pattern) => masked.replace(pattern, '[key]'), text)
    .replace(EMAIL, '[email]');
}
