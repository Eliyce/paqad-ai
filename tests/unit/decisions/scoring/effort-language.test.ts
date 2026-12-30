import { describe, expect, it } from 'vitest';

import {
  EFFORT_REFUSAL_WHY,
  assertNoEffortArgument,
  effortArgument,
} from '@/decisions/scoring/effort-language.js';

const ARGUES_FROM_EFFORT = [
  'Less work than the other option.',
  'It is quicker to build.',
  'We could do it later to save time.',
  'Faster to implement and ship.',
  'More build time for no gain.',
  'It takes less effort to write.',
  'Simpler to code than the alternative.',
  'A small change to write.',
  'Not worth the effort right now.',
  'A quick win for the team.',
  'Low effort, so we start here.',
  'Leave it out because it is more work.',
  'Defer it since it needs too much effort.',
  'Saves development time.',
  'Cheaper to build, so pick it.',
  'The effort to implement is high.',
  'It would take too long.',
  'Extra effort to wire in.',
];

const ARGUES_FROM_LASTING_COST = [
  'Quicker to open when a review is very long.',
  'Less work for the user on the common path.',
  'Faster to load for every user.',
  'Easier to maintain because it reuses one module.',
  'Adds one file that stays and needs care.',
  'Saves the user a step on every request.',
  'It waits for the platform team to ship their API.',
  'Later is right: a risk to live users must clear first.',
  'Cheaper to run per use.',
  'Slower to review when the file is very long.',
  'Less code to look after.',
  'Takes no more time on the common path than today.',
  'Less effort for the reviewer to check.',
];

describe('AC-4 a reason that argues from build effort is refused', () => {
  it.each(ARGUES_FROM_EFFORT)('refuses: %s', (text) => {
    expect(effortArgument(text).refused).toBe(true);
  });

  it.each(ARGUES_FROM_LASTING_COST)('lets through: %s', (text) => {
    expect(effortArgument(text).refused).toBe(false);
  });

  it('says why in the refusal and names the field and the phrase', () => {
    expect(() =>
      assertNoEffortArgument('options[0].lenses[2].reason', 'Less work overall.'),
    ).toThrow(/options\[0\]\.lenses\[2\]\.reason argues from build effort \("Less work"\)/);
    expect(() => assertNoEffortArgument('reason', 'Less work overall.')).toThrow(
      EFFORT_REFUSAL_WHY,
    );
    expect(() => assertNoEffortArgument('reason', 'Leaves one setting behind.')).not.toThrow();
  });
});
