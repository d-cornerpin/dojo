// The owner's doors name only channels that are set up AND working right now: iMessage is live when the
// bridge runs and the phone is readable, voice is live when a number exists and the outside address is up.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  getDbPath: () => ':memory:',
}));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {} }));

const live = vi.hoisted(() => ({
  bridge: false, readable: true as boolean | null, tunnel: { status: 'inactive', url: null as string | null },
  twilio: { configured: false, enabled: false, smsEnabled: false, voiceEnabled: false, accountSid: null, defaultFromNumber: null, voiceMaxMinutesPerCall: 30, voiceUnknownCallerAction: 'reject', voiceVoicemailGreeting: '', numbers: [] as Array<{ number: string; label: string | null; isDefault: boolean; smsEnabled: boolean; voiceEnabled: boolean }> },
}));
vi.mock('../imessage-bridge.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), isIMBridgeRunning: () => live.bridge }));
vi.mock('../imessage-health.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), messagesReadNow: () => live.readable, imsgMayControl: () => true }));
vi.mock('../tunnel.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), getTunnelStatus: () => ({ enabled: true, mode: 'quick', status: live.tunnel.status, url: live.tunnel.url, error: null, startedAt: null, cloudflaredInstalled: true }), outsideBase: () => (live.tunnel.status === 'active' && live.tunnel.url ? live.tunnel.url : null) }));
vi.mock('../../twilio/auth.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), getTwilioConfig: () => live.twilio }));

import { runMigrations } from '../../db/migrations.js';
import { getChannelCapabilities } from '../capability-registry.js';

const resetLive = (): void => {
  live.bridge = false;
  live.readable = true;
  live.tunnel = { status: 'inactive', url: null };
  live.twilio = { configured: false, enabled: false, smsEnabled: false, voiceEnabled: false, accountSid: null, defaultFromNumber: null, voiceMaxMinutesPerCall: 30, voiceUnknownCallerAction: 'reject', voiceVoicemailGreeting: '', numbers: [] };
};

beforeEach(() => {
  resetLive();
  mockDb.current = new Database(':memory:');
  runMigrations(mockDb.current);
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

// The box: the owner saved on iMessage, and the phone service switched on.
const ownerOnIMessage = (): void => {
  mockDb.current!.prepare(`INSERT OR REPLACE INTO config (key, value) VALUES ('imessage_approved_senders', ?)`)
    .run(JSON.stringify([{ address: '+15550009999', name: 'Owner', is_primary: true, sharing_level: 'open_book' }]));
  live.bridge = true;
};

const phoneServiceOn = (): void => {
  live.twilio = { configured: true, enabled: true, smsEnabled: true, voiceEnabled: true, accountSid: null, defaultFromNumber: null, voiceMaxMinutesPerCall: 30, voiceUnknownCallerAction: 'reject', voiceVoicemailGreeting: '', numbers: [{ number: '+15550003333', label: null, isDefault: true, smsEnabled: true, voiceEnabled: true }] };
  live.tunnel = { status: 'active', url: 'https://tunnel.example.com' };
};

describe("the owner's doors are only the channels set up", () => {
  it('iMessage is live only when the bridge runs and the phone is readable', () => {
    ownerOnIMessage();
    live.bridge = false;
    const caps = getChannelCapabilities();
    expect(caps.imessage.configured).toBe(true);
    expect(caps.imessage.live).toBe(false);
    live.bridge = true;
    expect(getChannelCapabilities().imessage.live).toBe(true);
    live.readable = false;
    expect(getChannelCapabilities().imessage.live).toBe(false);
  });

  it('voice is live only when a number exists and the outside address is up', () => {
    phoneServiceOn();
    live.tunnel = { status: 'inactive', url: null };
    expect(getChannelCapabilities().twilio.voiceLive).toBe(false);
    live.tunnel = { status: 'active', url: 'https://tunnel.example.com' };
    expect(getChannelCapabilities().twilio.voiceLive).toBe(true);
    live.twilio = { ...live.twilio, numbers: [] };
    expect(getChannelCapabilities().twilio.voiceLive).toBe(false);
  });
});