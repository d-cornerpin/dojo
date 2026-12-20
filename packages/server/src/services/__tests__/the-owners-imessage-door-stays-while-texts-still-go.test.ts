// The owner's iMessage door stays while texts still go: a helper that may not control Messages only stops files.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  getDbPath: () => ':memory:',
}));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {} }));

const live = vi.hoisted(() => ({ readable: true as boolean | null, mayControl: true }));
vi.mock('../imessage-bridge.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), isIMBridgeRunning: () => true }));
vi.mock('../imessage-health.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), messagesReadNow: () => live.readable, imsgMayControl: () => live.mayControl }));
vi.mock('../tunnel.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), getTunnelStatus: () => ({ enabled: true, mode: 'quick', status: 'inactive', url: null, error: null, startedAt: null, cloudflaredInstalled: true }), outsideBase: () => null }));
vi.mock('../../twilio/auth.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), getTwilioConfig: () => ({ configured: false, enabled: false, smsEnabled: false, voiceEnabled: false, accountSid: null, defaultFromNumber: null, voiceMaxMinutesPerCall: 30, voiceUnknownCallerAction: 'reject', voiceVoicemailGreeting: '', numbers: [] }) }));

import { runMigrations } from '../../db/migrations.js';
import { getChannelCapabilities } from '../capability-registry.js';
import { ownerDoors } from '../owner-now.js';
import { clearPlatformConfigCache } from '../../config/platform.js';

beforeEach(() => {
  live.readable = true;
  live.mayControl = true;
  mockDb.current = new Database(':memory:');
  runMigrations(mockDb.current);
  mockDb.current.prepare(`INSERT INTO agents (id, name) VALUES ('primary', 'Agent')`).run();
  mockDb.current.prepare(`INSERT OR REPLACE INTO config (key, value) VALUES ('primary_agent_id', 'primary')`).run();
  mockDb.current.prepare(`INSERT OR REPLACE INTO config (key, value) VALUES ('imessage_approved_senders', ?)`)
    .run(JSON.stringify([{ address: '+15550009999', name: 'Owner', is_primary: true, sharing_level: 'open_book' }]));
  clearPlatformConfigCache();
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

const imessageDoor = () => ownerDoors().find((d) => d.door === 'imessage');

describe("the owner's iMessage door stays while texts still go", () => {
  it('a helper that may not control Messages leaves iMessage live and the door listed', () => {
    live.mayControl = false;
    expect(getChannelCapabilities().imessage.live).toBe(true);
    expect(imessageDoor()).toBeDefined();
  });

  it('that door says it carries text only', () => {
    live.mayControl = false;
    expect(getChannelCapabilities().imessage.files).toBe(false);
    expect(imessageDoor()?.carries).toContain('text only');
    expect(imessageDoor()?.carries).not.toContain('text and files');
  });

  it('a helper that may control Messages makes the door carry text and files', () => {
    expect(getChannelCapabilities().imessage.files).toBe(true);
    expect(imessageDoor()?.carries).toBe('text and files');
  });

  it('an unreadable Messages database lists no iMessage door, whatever the helper says', () => {
    live.readable = false;
    for (const may of [true, false]) {
      live.mayControl = may;
      expect(getChannelCapabilities().imessage.live).toBe(false);
      expect(imessageDoor()).toBeUndefined();
    }
  });
});
