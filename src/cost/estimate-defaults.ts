export const ESTIMATE_MIN_HISTORY = 5;
export const ESTIMATE_MAX_BUNDLES = 50;
export const ESTIMATE_BUDGET_MS = 300;
export const ESTIMATE_CURRENCY = 'USD';
export const ESTIMATE_DEFAULT_MODEL = 'claude-opus-5-5';
export const ESTIMATE_LOW_QUANTILE = 0.25;
export const ESTIMATE_HIGH_QUANTILE = 0.75;

export const ESTIMATE_TOKEN_MIX = {
  input: 0.02,
  output: 0.04,
  cache_read: 0.86,
  cache_write: 0.08,
} as const;

export interface StageDefault {
  stage: string;
  minutes: readonly [number, number];
  tokens: readonly [number, number];
}

export const FULL_LANE_DEFAULTS: readonly StageDefault[] = [
  { stage: 'planning', minutes: [5, 15], tokens: [300_000, 1_200_000] },
  { stage: 'specification', minutes: [15, 45], tokens: [1_500_000, 5_000_000] },
  { stage: 'development', minutes: [30, 120], tokens: [4_000_000, 15_000_000] },
  { stage: 'review', minutes: [10, 30], tokens: [1_000_000, 4_000_000] },
  { stage: 'checks', minutes: [5, 20], tokens: [500_000, 2_000_000] },
  { stage: 'documentation_sync', minutes: [5, 15], tokens: [300_000, 1_500_000] },
];

export const LANE_DEFAULT_SCALE: Readonly<Record<'fast' | 'graduated' | 'full', number>> = {
  fast: 0.4,
  graduated: 0.6,
  full: 1,
};
