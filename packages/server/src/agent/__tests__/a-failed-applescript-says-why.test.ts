// A script that was cut or died without a word on stderr still tells the agent what happened.

import { describe, it, expect, vi } from 'vitest';

vi.mock('../stop-bound-run.js', () => ({
  programOnPath: () => true,
  runBoundToTheStop: async () => { throw Object.assign(new Error('osascript failed (timed out after 300000 ms)'), { stderr: '' }); },
}));
vi.mock('../model.js', () => ({}));
vi.mock('../../services/vision-model.js', () => ({}));

import { applescriptRun } from '../system-control.js';

describe('applescript_run', () => {
  it('names the bound that ended the script', async () => {
    expect(await applescriptRun('agent-a', { script: 'delay 400' })).toBe('AppleScript error: osascript failed (timed out after 300000 ms)');
  });
});
