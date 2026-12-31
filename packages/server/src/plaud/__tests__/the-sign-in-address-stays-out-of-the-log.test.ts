// The Plaud sign-in address reaches the card and never the log.
import { describe, it, expect, vi } from 'vitest';
import { EventEmitter } from 'node:events';

const { frames, pipe } = vi.hoisted(() => ({ frames: vi.fn(), pipe: { out: null as null | import('node:events').EventEmitter } }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: frames }));
vi.mock('node:child_process', async (actual) => ({
  ...await actual<typeof import('node:child_process')>(),
  spawn: () => Object.assign(new EventEmitter(), { stdout: pipe.out = new EventEmitter(), stderr: new EventEmitter(), kill: () => true }),
}));

import { readLogEntries } from '../../logger.js';
import { startPlaudLogin } from '../auth.js';

describe('a Plaud sign-in', () => {
  it('shows the address on the card and writes it in no log line', async () => {
    const address = 'https://example.com/sign-in?code=one-time-code';

    await startPlaudLogin();
    pipe.out!.emit('data', Buffer.from(`Open ${address} to sign in\n`));

    expect(frames).toHaveBeenCalledWith({ type: 'plaud:auth_url', url: address });
    const log = (): string => JSON.stringify(readLogEntries());
    await vi.waitFor(() => expect(log()).toContain('Plaud auth URL captured'));
    expect(log()).not.toContain('one-time-code');
  });
});
