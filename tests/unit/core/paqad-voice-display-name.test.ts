import { afterEach, describe, expect, it } from 'vitest';

import { currentDisplayName, useDisplayNameRoot } from '@/bundle/current.js';
import { frameLead, PAQAD_FRAME_LEAD, paqadFrameLead } from '@/core/constants/paqad-voice.js';
import { auditTurnNarration, unnarratedAdvisory } from '@/stage-evidence/narration-audit.js';

import { writeBundleYaml } from '../_helpers/bundle-fixture.js';
import { useTempRoots } from '../_helpers/temp-roots.js';

const tempRoot = useTempRoots('paqad-voice-');

afterEach(() => useDisplayNameRoot(undefined));

describe('stage lines and the frame lead use the display name (AC-6, AC-7)', () => {
  it('AC-6 a stage line in an Acme project leads with Acme', () => {
    const root = tempRoot();
    writeBundleYaml(root);
    useDisplayNameRoot(root);
    expect(currentDisplayName()).toBe('Acme');
    expect(frameLead()).toBe('**▸ Acme**');
    expect(paqadFrameLead('checks green')).toBe('**▸ Acme** · checks green');
    expect(unnarratedAdvisory(['planning'])).toMatch(/^▸ Acme · /);
    expect(unnarratedAdvisory(['planning'])).not.toMatch(/(?<![./\w$-])paqad(?![\w@-])/);
  });

  it('AC-7 without bundle.yaml the frame lead reads paqad as today', () => {
    useDisplayNameRoot(tempRoot());
    expect(frameLead()).toBe(PAQAD_FRAME_LEAD);
    expect(paqadFrameLead('checks green')).toBe('**▸ paqad** · checks green');
  });

  it('accepts narration with either the display name or the default name', () => {
    const root = tempRoot();
    writeBundleYaml(root);
    useDisplayNameRoot(root);
    const transcript = JSON.stringify({
      type: 'assistant',
      message: { content: [{ type: 'text', text: '▸ Acme · planning done' }] },
    });
    expect(auditTurnNarration({ transcriptText: transcript, recorded: ['planning'] })).toEqual([]);
  });
});
