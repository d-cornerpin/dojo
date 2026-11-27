// Turning iMessage on in Settings goes through the one channel switch: with no owner starred it is refused with
// the sentence the set_channel tool gives, and nothing is saved; with an owner it saves and starts the bridge.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

vi.mock('../../../logger.js', () => {
  const noop = (): void => {};
  return {
    createLogger: () => ({ debug: noop, info: noop, warn: noop, error: noop }),
    setLogLevel: noop, setLogBroadcast: noop, readLogEntries: () => [],
  };
});
const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../../db/connection.js', () => ({
  getDb: () => {
    if (!mockDb.current) throw new Error('test DB not initialized');
    return mockDb.current;
  },
  closeDb: vi.fn(),
  getDbPath: () => ':memory:',
}));
vi.mock('../../ws.js', () => ({ broadcast: vi.fn(), stampPersistedRow: (e: unknown) => e }));
vi.mock('../../../agent/runtime.js', () => ({
  enforceModelCapabilities: vi.fn(),
  injectAttachmentBlocks: vi.fn(),
  getAgentRuntime: () => ({ handleMessage: vi.fn(async () => {}) }),
}));
const bridge = vi.hoisted(() => ({ owner: null as string | null, started: [] as string[], stopped: 0 }));
vi.mock('../../../services/imessage-bridge.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../services/imessage-bridge.js')>()),
  bridgeOwnerAddress: () => bridge.owner,
  startIMBridge: (owner: string) => { bridge.started.push(owner); },
  stopIMBridge: () => { bridge.stopped += 1; },
}));

import { runMigrations } from '../../../db/migrations.js';
import { configRouter } from '../config.js';

const put = (value: string) => configRouter.request('/settings/imessage_enabled', {
  method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ value }),
});
const stored = (): string | null =>
  (mockDb.current!.prepare("SELECT value FROM config WHERE key = 'imessage_enabled'").get() as { value: string } | undefined)?.value ?? null;

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  bridge.owner = null; bridge.started = []; bridge.stopped = 0;
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('turning iMessage on in Settings', () => {
  it('with no owner starred is refused with the set_channel sentence and saves nothing', async () => {
    const res = await put('true');
    expect(res.status).toBe(400);
    const body = await res.json() as { ok: boolean; error: string };
    expect(body.ok).toBe(false);
    expect(body.error).toBe("Can't enable the iMessage bridge yet: there is no owner on the Approved list. Star the owner in Settings → Channels first.");
    expect(stored()).toBeNull();
    expect(bridge.started).toEqual([]);
  });

  it('with an owner starred saves "on" and starts the bridge for that owner', async () => {
    bridge.owner = '+15555550100';
    expect((await put('true')).status).toBe(200);
    expect(stored()).toBe('true');
    expect(bridge.started).toEqual(['+15555550100']);
  });

  it('turning it off saves "off" and stops the bridge', async () => {
    expect((await put('false')).status).toBe(200);
    expect(stored()).toBe('false');
    expect(bridge.stopped).toBe(1);
  });
});
