// The named tunnel's token is handed to cloudflared in its environment, never where the process list shows it.

import { describe, it, expect, vi } from 'vitest';
import { EventEmitter } from 'node:events';

const { spawn } = vi.hoisted(() => ({ spawn: vi.fn() }));

vi.mock('node:child_process', () => ({ execSync: () => '', spawn }));
vi.mock('../imessage-bridge.js', () => ({ sendAlert: async () => {} }));
vi.mock('../../config/loader.js', async (orig) => ({
  ...(await orig<typeof import('../../config/loader.js')>()),
  getProviderCredential: () => 'the-secret-token',
}));

import { startTunnel, stopTunnel } from '../tunnel.js';

spawn.mockImplementation(() => Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), kill: () => true }));

describe('starting a named tunnel', () => {
  it('passes the token in the environment, beside the rest of it, and not as an argument', () => {
    startTunnel('named');
    const [command, args, options] = spawn.mock.calls[0];
    stopTunnel();
    expect([command, ...args].join(' ')).toBe('cloudflared tunnel run');
    expect(options.env).toMatchObject({ TUNNEL_TOKEN: 'the-secret-token', PATH: process.env.PATH });
  });
});
