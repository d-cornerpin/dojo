// Screen Sharing the Mac already had on stays on when the feature is switched off, but the Dojo's own relay to a
// connected viewer is cut.
import { describe, it, expect, vi } from 'vitest';
import { EventEmitter } from 'node:events';

const tcp = Object.assign(new EventEmitter(), { write: vi.fn(), destroy: vi.fn() });
// The relay's connection, and the status probe's, which finds nothing listening.
vi.mock('node:net', () => ({ default: {
  connect: () => tcp,
  Socket: class extends EventEmitter { setTimeout() {} destroy() {} connect() { queueMicrotask(() => this.emit('error', new Error('closed'))); } },
} }));
vi.mock('node:child_process', () => ({ execFile: (...args: unknown[]) => (args.at(-1) as (e: Error) => void)(new Error('not in a test')) }));
vi.mock('jsonwebtoken', () => ({ default: { verify: () => ({ userId: 'admin' }) } }));
vi.mock('../../db/connection.js', () => ({ getDb: () => ({ prepare: () => ({ get: () => ({ value: '0' }), all: () => [] }) }) }));
const enabled = { value: true };
vi.mock('../../config/config-value.js', () => ({ getConfigValue: () => null, setConfigValue: vi.fn() }));
vi.mock('../manager.js', async (orig) => ({
  ...(await orig<typeof import('../manager.js')>()),
  isScreenShareEnabled: () => enabled.value,
}));

import { createVncBridge } from '../bridge.js';
import { disable } from '../manager.js';

describe('switching screen sharing off', () => {
  it('closes the viewer that is already connected', async () => {
    const ws = { send: vi.fn(), close: vi.fn() };
    createVncBridge('token').open(ws as never);

    await disable();

    expect(tcp.destroy).toHaveBeenCalled();
    expect(ws.close).toHaveBeenCalledWith(1008, 'Screen sharing is disabled');
  });
});
