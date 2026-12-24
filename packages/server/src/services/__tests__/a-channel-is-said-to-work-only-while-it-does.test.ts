// The channel statuses and the channel report say a channel works only while it does, and count each mailbox's own list.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({ getDb: () => mockDb.current!, getDbPath: () => ':memory:' }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {} }));
const live = vi.hoisted(() => ({ readable: true, up: false }));
vi.mock('../imessage-bridge.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), isIMBridgeRunning: () => true }));
vi.mock('../imessage-health.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), messagesReadNow: () => live.readable }));
vi.mock('../presence.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), isImessageConfigured: () => true }));
vi.mock('../tunnel.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), outsideBase: () => (live.up ? 'https://dojo.example.com' : null) }));
vi.mock('../../twilio/auth.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), getTwilioConfig: () => ({ configured: true, enabled: true, smsEnabled: true, voiceEnabled: true, voiceMaxMinutesPerCall: 30, voiceUnknownCallerAction: 'reject', numbers: [{ number: '+15550003333', label: null, isDefault: true }] }) }));
vi.mock('../../google/accounts.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), listGoogleAccounts: (slot: string) => (slot === 'agent' ? [1, 2].map((n) => ({ id: `g${n}`, email: `box${n}@example.com`, connected: true, watchEmail: true, sendEmail: true })) : []) }));
vi.mock('../channel-safe-senders.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), getMailSafeSenders: (_p: string, id: string) => (id === 'g2' ? [{}, {}] : []) }));

import { runMigrations } from '../../db/migrations.js';
import { listChannelStatuses } from '../capability-registry.js';
import { buildChannelInspectReport } from '../channel-inspect.js';

const inbound = () => Object.fromEntries(listChannelStatuses().map((c) => [c.name, c.inboundLive]));

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations(mockDb.current);
  live.readable = true;
  live.up = false;
});

describe('a channel that does not work now', () => {
  it('is not listed as received on: unreadable iMessage, and SMS with the outside address down', () => {
    live.readable = false;
    expect(inbound()).toMatchObject({ imessage: false, sms: false });
    live.readable = true;
    live.up = true;
    expect(inbound()).toMatchObject({ imessage: true, sms: true });
  });

  it('is not reported as working: iMessage that cannot be read, voice with the outside address down', () => {
    live.readable = false;
    const report = buildChannelInspectReport();
    expect(report).toContain('Working right now: no.');
    expect(report).toContain('Voice switched on, but not reachable now: the outside address is down.');
    expect(report).not.toContain('Voice reachable');
    live.up = true;
    expect(buildChannelInspectReport()).toContain('Voice reachable');
  });

  it('each mailbox of one kind shows its own safe-sender count', () => {
    const report = buildChannelInspectReport();
    expect(report).toMatch(/box1@example\.com .* 0 safe sender/);
    expect(report).toMatch(/box2@example\.com .* 2 safe sender/);
  });
});
