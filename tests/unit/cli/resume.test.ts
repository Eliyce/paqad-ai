import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createResumeCommand } from '@/cli/commands/resume.js';
import { createStageCommand } from '@/cli/commands/stage.js';
import { createProgram } from '@/cli/program.js';
import { readSessionControl } from '@/feature-evidence/session-control.js';
import { closeActiveFeature, currentFeature } from '@/feature-evidence/stage-ledger.js';
import { handleUsageHook } from '@/stage-evidence/usage-stop.js';

describe('paqad-ai resume command', () => {
  let root: string;
  const SES = 'ses_cli_resume';

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'paqad-cli-resume-'));
    mkdirSync(join(root, '.paqad'), { recursive: true });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    process.exitCode = undefined;
    rmSync(root, { recursive: true, force: true });
  });

  async function stage(...args: string[]): Promise<void> {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await createStageCommand().parseAsync([...args, '--project-root', root, '--session', SES], {
      from: 'user',
    });
  }

  async function resume(...args: string[]): Promise<string[]> {
    const lines: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((line: string) => lines.push(String(line)));
    await createResumeCommand().parseAsync([...args, '--project-root', root, '--session', SES], {
      from: 'user',
    });
    return lines;
  }

  it('is registered on the program', () => {
    const names = createProgram().commands.map((command) => command.name());
    expect(names).toContain('resume');
  });

  it('reactivates a paused feature by issue ref', async () => {
    await stage('start', 'planning', '--title', 'Route first workflows', '--issue', '339');
    await stage('start', 'planning', '--title', 'Second feature', '--issue', '340');
    const active = currentFeature(root, SES)!;
    expect(active.startsWith('340-')).toBe(true);

    const lines = await resume('--feature', '339');
    expect(lines.some((line) => line.includes('"resumed":true'))).toBe(true);
    expect(currentFeature(root, SES)!.startsWith('339-')).toBe(true);
  });

  it('exits non-zero when the ref matches no recorded change', async () => {
    await stage('start', 'planning', '--title', 'Only feature', '--issue', '339');
    const errors: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((line: string) => errors.push(String(line)));
    await resume('--feature', 'does-not-exist');
    expect(process.exitCode).toBe(1);
    expect(errors.join('\n')).toContain('could not resume');
  });

  it('reaches a change the session control no longer holds', async () => {
    await stage('start', 'planning', '--title', 'Displaced feature', '--issue', '540');
    const displaced = currentFeature(root, SES)!;
    expect(displaced.startsWith('540-')).toBe(true);
    closeActiveFeature(root, SES);
    expect(currentFeature(root, SES)).toBeNull();
    expect(readSessionControl(root, SES)).toMatchObject({ active: null, paused: [] });

    const lines = await resume('--feature', '540');

    expect(lines.some((line) => line.includes('"resumed":true'))).toBe(true);
    expect(currentFeature(root, SES)).toBe(displaced);
  });

  it('AC-28 AC-30: --continue restarts the interrupted stage once and a second continue says already resumed', async () => {
    await stage('start', 'planning', '--title', 'Stopped feature', '--issue', '777');
    const first = await resume('--continue', '--json');
    expect(JSON.parse(first.at(-1)!)).toMatchObject({
      status: 'continued',
      stage: 'planning',
      finished: [],
      previous: null,
    });
    const second = await resume('--continue');
    expect(second.join('\n')).toContain('already resumed');
  });

  it.each([false, true])(
    '--continue after a newer interrupt asks for continue paqad only and exits 0, at a terminal: %s',
    async (isTTY) => {
      const tty = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');
      try {
        await stage('start', 'planning', '--title', 'Interrupted again', '--issue', '780');
        const interrupt = { session_id: SES, hook_event_name: 'Interrupt', source: 'user' };
        handleUsageHook(root, JSON.stringify(interrupt), new Date(Date.now() + 3_600_000));
        Object.defineProperty(process.stdout, 'isTTY', { value: isTTY, configurable: true });
        const lines = await resume('--continue');
        expect(lines).toHaveLength(1);
        expect(lines[0]).toContain('was interrupted again. Say "continue paqad" to restart it.');
        expect(process.exitCode).toBeUndefined();
      } finally {
        if (tty) Object.defineProperty(process.stdout, 'isTTY', tty);
        else delete (process.stdout as { isTTY?: boolean }).isTTY;
      }
    },
  );

  it('RES-5: --continue with no change in the session exits non-zero; resume alone still needs --feature', async () => {
    const lines = await resume('--continue', '--json');
    expect(JSON.parse(lines.at(-1)!)).toMatchObject({ status: 'no-change' });
    expect(process.exitCode).toBe(1);
    process.exitCode = undefined;
    const errors: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((line: string) => errors.push(String(line)));
    await resume();
    expect(process.exitCode).toBe(1);
    expect(errors.join('\n')).toContain('--continue');
  });
  it('RES-5: --continue in text names the stage to run again, for a script and for a person at a terminal', async () => {
    const tty = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');
    try {
      await stage('start', 'planning', '--title', 'Stopped in text', '--issue', '778');
      Object.defineProperty(process.stdout, 'isTTY', { value: false, configurable: true });
      const script = await resume('--continue');
      expect(script.at(-1)).toBe('Run the planning stage again now.');
      await stage('start', 'planning', '--title', 'Stopped at a terminal', '--issue', '779');
      Object.defineProperty(process.stdout, 'isTTY', { value: true, configurable: true });
      const person = await resume('--continue');
      expect(person.at(-1)).toContain('Send any prompt in your AI tool, such as "continue paqad"');
      expect(person.at(-1)).toContain('runs planning again; paqad starts no agent itself.');
    } finally {
      if (tty) Object.defineProperty(process.stdout, 'isTTY', tty);
      else delete (process.stdout as { isTTY?: boolean }).isTTY;
    }
  });
});
