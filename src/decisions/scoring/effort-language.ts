import { ScoringRefusal } from './score.js';

const BUILD_VERBS =
  'build|built|write|written|code|coding|implement|implementation|make|ship|create|do|set up|wire';
const PEOPLE =
  'users?|people|person|reviewers?|owners?|customers?|agents?|maintainers?|readers?|callers?|teams?';

const EFFORT_PATTERNS: readonly RegExp[] = [
  new RegExp(
    `\\b(?:less|least|fewer|more|extra|much|little|lower|higher|low|high|minimal)[- ](?:work|effort)\\b(?!\\s+(?:for|on|from)\\s+(?:the\\s+|a\\s+|every\\s+|each\\s+)?(?:${PEOPLE})\\b)`,
    'i',
  ),
  new RegExp(
    `\\b(?:quick|quicker|fast|faster|easy|easier|simple|simpler|cheap|cheaper|small|smaller|trivial|straightforward|cost(?:s|ly)?|expensive|hard|harder|slow|slower|longer)\\s+(?:to|than)\\s+(?:${BUILD_VERBS})\\b`,
    'i',
  ),
  new RegExp(
    `\\btakes?\\s+(?:less|more)\\s+(?:time|effort|work)\\s+to\\s+(?:${BUILD_VERBS})\\b`,
    'i',
  ),
  /\b(?:build|dev|development|implementation|engineering|coding|writing)[- ](?:time|effort|cost|work)\b/i,
  /\b(?:effort|time|work|hours|days|weeks)\s+(?:to|of)\s+(?:build|write|implement|code)\b/i,
  /\bto\s+save\s+(?:some\s+|the\s+|us\s+|our\s+)?(?:time|effort|work)\b/i,
  /\bsav(?:e|es|ing)\s+(?:build|dev|developer|development|implementation|engineering|coding)[- ](?:time|effort|work)\b/i,
  /\b(?:later|defer(?:red)?|postpone[d]?|skip(?:ped)?|leave\s+out|cut)\b[^.]{0,40}\b(?:because|since|as|to)\b[^.]{0,30}\b(?:more\s+work|too\s+much\s+(?:work|effort)|effort|bigger|larger)\b/i,
  /\bnot\s+worth\s+the\s+(?:effort|work|time)\b/i,
  /\b(?:quick|easy|cheap)\s+(?:win|fix)\b/i,
  /\blow[- ]effort\b/i,
  /\bwould\s+take\s+(?:too\s+long|a\s+lot\s+of\s+(?:time|work))\b/i,
  /\b(?:big|bigger|small|smaller|tiny|large|larger|huge)\s+(?:change|job|rewrite|diff)\s+to\s+(?:write|build|make|implement)\b/i,
];

export interface EffortFinding {
  refused: boolean;
  phrase?: string;
}

export function effortArgument(text: string): EffortFinding {
  for (const pattern of EFFORT_PATTERNS) {
    const match = pattern.exec(text);
    if (match) return { refused: true, phrase: match[0] };
  }
  return { refused: false };
}

export const EFFORT_REFUSAL_WHY =
  'Building is free and code is a cost: how long an option takes to build never counts for or against it. Argue from what stays behind to look after, running cost or waiting time for users.';

export function assertNoEffortArgument(field: string, text: string): void {
  const found = effortArgument(text);
  if (found.refused) {
    throw new ScoringRefusal(
      `${field} argues from build effort ("${found.phrase}"). ${EFFORT_REFUSAL_WHY}`,
    );
  }
}
