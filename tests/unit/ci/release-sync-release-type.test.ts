import { describe, expect, it } from 'vitest';

import { markChangelog, releaseBody, releaseTypeProblem } from '../../../scripts/release-sync.mjs';

const log = (body: string) =>
  `# paqad-ai\n\n## 2.0.0\n\n${body}\n\n## 1.9.0\n\nRelease type: minor\n\n### Minor Changes\n\n- abc1234: older\n`;

describe('release notes state the release type (AC-34, AC-35, AC-36)', () => {
  it('AC-34 marks major, minor and patch, and fails a major without BREAKING naming the changeset', () => {
    expect(markChangelog(log('### Major Changes\n\n- abc1234: BREAKING: hooks moved'))).toContain(
      '## 2.0.0\n\nRelease type: major\n',
    );
    expect(() => markChangelog(log('### Major Changes\n\n- abc1234: hooks moved'))).toThrow(
      /hooks moved/,
    );
    expect(markChangelog(log('### Minor Changes\n\n- abc1234: new verb'))).toContain(
      '## 2.0.0\n\nRelease type: minor\n',
    );
    expect(markChangelog(log('### Patch Changes\n\n- abc1234: fix'))).toContain(
      '## 2.0.0\n\nRelease type: patch\n',
    );
  });

  it('AC-35 a missing or misspelled Release type line fails the release check', () => {
    expect(releaseTypeProblem('### Minor Changes\n\n- a')).toMatch(/does not start/);
    expect(releaseTypeProblem('Release kind: minor\n\n### Minor Changes')).toMatch(
      /does not start/,
    );
    expect(releaseTypeProblem('Release type: patch\n\n### Minor Changes\n\n- a')).toMatch(
      /says patch/,
    );
    expect(releaseTypeProblem('Release type: minor\n\n### Minor Changes\n\n- a')).toBeNull();
  });

  it('AC-36 the GitHub Release body starts with the section Release type line', () => {
    const section = 'Release type: minor\n\n### Minor Changes\n\n- a';
    expect(releaseBody(section).split('\n')[0]).toBe('Release type: minor');
    expect(releaseBody('### Patch Changes\n\n- a').split('\n')[0]).toBe('Release type: patch');
  });
});
