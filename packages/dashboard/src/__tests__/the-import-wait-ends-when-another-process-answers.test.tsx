// A tab that slept through a restart still ends its wait: the same version from a process started later.
import { it, expect, vi } from 'vitest';

vi.mock('../lib/api', () => ({ getVersion: vi.fn(async () => ({ ok: true, data: { version: '2.0.0', startedAt: 200, episode: null } })) }));

import { waitForRestart } from '../lib/wait-for-restart';

it('arrives when the start time has changed, with no failed poll seen', async () => {
  const ac = new AbortController();
  const outcome = waitForRestart({ expectedVersion: null, previousVersion: '2.0.0', previousStartedAt: 100, signal: ac.signal, intervalMs: 1 });
  const giveUp = setTimeout(() => ac.abort(), 500);
  expect(await outcome).toEqual({ state: 'ready' });
  clearTimeout(giveUp);
});
