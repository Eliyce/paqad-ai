import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { OPENAI_PLUGIN_REMOTE, OPENAI_PLUGIN_REPO } from '../../../scripts/release-sync.mjs';

import { cleanTempDirs, fixture, run, tagPlugin, type Fixture } from './release-sync-harness.js';

afterEach(cleanTempDirs);

function openaiCheck(f: Fixture, latest: string, remotePath = f.plugin) {
  return run(f, 'openai-check', {
    FAKE_NPM_LATEST: latest,
    GIT_CONFIG_KEY_0: `url.file://${remotePath}.insteadOf`,
    GIT_CONFIG_VALUE_0: OPENAI_PLUGIN_REMOTE,
  });
}

describe.skipIf(process.platform === 'win32')('#924 release-sync openai-check', () => {
  it('AC-7 FR-39: fails naming both versions and the OpenAI plugin repo when its tag is behind npm', () => {
    const f = fixture(['1.0.0']);
    tagPlugin(f, '1.0.0');
    const result = openaiCheck(f, '1.1.0');
    expect(result.status).toBe(1);
    expect(result.stdout).toContain(
      '::error::The OpenAI plugin is behind npm: npm latest is 1.1.0, the newest tag in Eliyce/paqad-openai-plugin is 1.0.0.',
    );
    expect(OPENAI_PLUGIN_REPO).toBe('Eliyce/paqad-openai-plugin');
  });

  it('AC-7: passes when the OpenAI plugin matches npm latest', () => {
    const f = fixture(['1.0.0']);
    tagPlugin(f, '1.0.0');
    const result = openaiCheck(f, '1.0.0');
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(result.stdout).toContain('The OpenAI plugin is at 1.0.0, matching npm latest 1.0.0.');
  });

  it('AC-7: fails rather than passes when the OpenAI plugin repo is unreachable', () => {
    const f = fixture(['1.0.0']);
    const result = openaiCheck(f, '1.0.0', join(f.repo, '..', 'missing.git'));
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('::error::');
  });
});
