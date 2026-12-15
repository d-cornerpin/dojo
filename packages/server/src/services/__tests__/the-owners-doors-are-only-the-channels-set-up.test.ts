// The owner's doors name only channels that are set up AND working right now: iMessage is live when the
// bridge runs and the phone is readable, voice is live when a number exists and the outside address is up;
// the owner's switch never cuts a door, so the list is the same with it on or off.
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
// Every read of the owner's messages is counted, so a test can say a door render reads them ONCE.
const reads = vi.hoisted(() => ({ calls: 0 }));
vi.mock('../imessage-bridge.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), isIMBridgeRunning: () => live.bridge }));
vi.mock('../imessage-health.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), messagesReadNow: () => live.readable, imsgMayControl: () => true }));
vi.mock('../tunnel.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), getTunnelStatus: () => ({ enabled: true, mode: 'quick', status: live.tunnel.status, url: live.tunnel.url, error: null, startedAt: null, cloudflaredInstalled: true }), outsideBase: () => (live.tunnel.status === 'active' && live.tunnel.url ? live.tunnel.url : null) }));
vi.mock('../../twilio/auth.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), getTwilioConfig: () => live.twilio }));
vi.mock('../../tracker/owner-words.js', async (orig) => {
  const real = await orig<Record<string, unknown>>();
  const wroteAfter = real.ownerWroteAfter as (...a: unknown[]) => unknown;
  return { ...real, ownerWroteAfter: (...a: unknown[]) => { reads.calls++; return wroteAfter(...a); } };
});

import { runMigrations } from '../../db/migrations.js';
import { getChannelCapabilities } from '../capability-registry.js';
import { ownerDoors, replyGoesElsewhere } from '../owner-now.js';
import { openTurnContext, endTurnContext } from '../../agent/turn-context.js';
import { clearPlatformConfigCache } from '../../config/platform.js';
import { insertGoogleAccount } from '../../google/accounts.js';
import { insertMicrosoftAccount } from '../../microsoft/accounts.js';
import { insertMessage } from '../../memory/message-store.js';
import { ownerWroteAfter } from '../../tracker/owner-words.js';
import { inboundIMessageText } from '../../tools/inbound-fences.js';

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
  // The main agent the doors are read for.
  mockDb.current.prepare(`INSERT INTO agents (id, name) VALUES ('primary', 'Agent')`).run();
  mockDb.current.prepare(`INSERT OR REPLACE INTO config (key, value) VALUES ('primary_agent_id', 'primary')`).run();
  clearPlatformConfigCache();
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

const setConfig = (key: string, value: string): void => {
  mockDb.current!.prepare('INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)').run(key, value);
};
const switchOn = (): void => { setConfig('initiative', 'on'); };

// Turn addresses: a contact, another agent, the owner himself.
const CONTACT = { kind: 'person', isOwner: false, senderId: '+15550001111', inboundChannel: 'imessage', name: 'Coordinator' };
const PEER = { kind: 'agent', isOwner: false, senderId: 'helper', inboundChannel: null, name: 'Helper' };
const OWNER_SELF = { kind: 'person', isOwner: true, senderId: '+15550009999', inboundChannel: 'imessage', name: 'Owner' };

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

// The mail part of the box: the agent's mailbox (send as saved) and the owner's own mailbox.
const mailBox = (sendEmail: boolean): void => {
  insertGoogleAccount({ kind: 'agent', email: 'agent@example.com', connected: true, sendEmail });
  insertGoogleAccount({ kind: 'user', email: 'owner@example.com', connected: true });
};

// The Teams part of the box: a work Microsoft account, the owner starred on the Teams list, one stored Teams row
// from him naming his chat.
const teamsBox = (ownerPrimary: boolean): void => {
  insertMicrosoftAccount({ kind: 'agent', email: 'work@example.com', accountType: 'entra', connected: true });
  setConfig('teams_approved_senders', JSON.stringify([{ address: 'owner@example.com', name: 'Owner', is_primary: ownerPrimary, sharing_level: 'open_book' }]));
  insertMessage({ agentId: 'primary', role: 'user', content: '[SOURCE: TEAMS MESSAGE FROM Owner] hi', channel: 'teams', senderId: 'owner@example.com', inboundMeta: JSON.stringify({ channel: 'teams', sender: 'owner@example.com', chatId: 'chat-1', relation: 'owner' }) });
};

// Every part of the box except the switch.
const everythingBox = (): void => { ownerOnIMessage(); phoneServiceOn(); mailBox(true); teamsBox(true); };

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

describe("the owner's doors", () => {
  it('a box with only the dashboard and the switch on shows the dashboard door with its reply words', () => {
    switchOn();
    expect(ownerDoors()).toEqual([{
      door: 'dashboard', label: 'Dashboard', how: 'write it as your reply',
      carries: 'anything', reachesNow: true, history: '',
    }]);
  });

  it('the phone box opens the dashboard, iMessage, text and call doors, in that order', () => {
    ownerOnIMessage(); phoneServiceOn(); switchOn();
    const doors = ownerDoors();
    expect(doors.map((d) => d.door)).toEqual(['dashboard', 'imessage', 'sms', 'call']);
    expect(doors.find((d) => d.door === 'sms')?.carries).toBe('up to 1,600 characters, no files');
    expect(doors.find((d) => d.door === 'call')?.how).toBe('voice_call to +15550009999');
  });

  it('a down tunnel closes the call door; a stopped bridge closes the iMessage door', () => {
    ownerOnIMessage(); phoneServiceOn(); switchOn();
    live.tunnel = { status: 'inactive', url: null };
    expect(ownerDoors().map((d) => d.door)).not.toContain('call');
    live.tunnel = { status: 'active', url: 'https://tunnel.example.com' };
    live.bridge = false;
    expect(ownerDoors().map((d) => d.door)).not.toContain('imessage');
  });

  it('a number known only from the voice list gets a call door and no text door', () => {
    phoneServiceOn(); switchOn();
    setConfig('imessage_approved_senders', JSON.stringify([{ address: 'owner@example.com', name: 'Owner', is_primary: true, sharing_level: 'open_book' }]));
    setConfig('twilio_voice_approved_callers', JSON.stringify([{ address: '+15550009999', name: 'Owner', is_primary: true, sharing_level: 'open_book' }]));
    const doors = ownerDoors();
    expect(doors.find((d) => d.door === 'call')?.how).toBe('voice_call to +15550009999');
    expect(doors.map((d) => d.door)).not.toContain('sms');
  });

  it('the switch off still names the doors that exist', () => {
    ownerOnIMessage(); phoneServiceOn();
    expect(ownerDoors().map((d) => d.door)).toEqual(['dashboard', 'imessage', 'sms', 'call']);
  });

  it('an Out owner is not reachable at the dashboard right now', () => {
    switchOn();
    setConfig('user_presence', 'away');
    expect(ownerDoors().find((d) => d.door === 'dashboard')?.reachesNow).toBe(false);
  });

  it("a contact's turn makes the dashboard door say raise", () => {
    switchOn();
    const ctx = openTurnContext('primary');
    ctx.address = CONTACT as never;
    expect(ownerDoors().find((d) => d.door === 'dashboard')?.how).toBe('record it with raise, channel dashboard, and put the words in message');
    endTurnContext('primary');
  });

  it("an agent's turn makes the dashboard door say raise too", () => {
    switchOn();
    const ctx = openTurnContext('primary');
    ctx.address = PEER as never;
    expect(ownerDoors().find((d) => d.door === 'dashboard')?.how).toBe('record it with raise, channel dashboard, and put the words in message');
    endTurnContext('primary');
  });

  it("the owner's own turn keeps the reply words", () => {
    switchOn();
    const ctx = openTurnContext('primary');
    ctx.address = OWNER_SELF as never;
    expect(ownerDoors().find((d) => d.door === 'dashboard')?.how).toBe('write it as your reply');
    endTurnContext('primary');
  });

  it('the whole box opens six doors, the mail and Teams doors last', () => {
    everythingBox(); switchOn();
    const doors = ownerDoors();
    expect(doors.map((d) => d.door)).toEqual(['dashboard', 'imessage', 'sms', 'call', 'email', 'teams']);
    expect(doors.find((d) => d.door === 'email')?.how).toBe('gmail_send to owner@example.com');
    expect(doors.find((d) => d.door === 'teams')?.how).toBe('teams_send_message to chat chat-1');
  });

  it('an agent mailbox that may not send opens no mail door', () => {
    ownerOnIMessage(); phoneServiceOn(); mailBox(false); teamsBox(true); switchOn();
    expect(ownerDoors().map((d) => d.door)).not.toContain('email');
  });

  it('a Teams list without a starred owner record opens no Teams door', () => {
    ownerOnIMessage(); phoneServiceOn(); mailBox(true); teamsBox(false); switchOn();
    expect(ownerDoors().map((d) => d.door)).not.toContain('teams');
  });

  it('the whole box with the switch off still names the six doors that exist', () => {
    everythingBox();
    expect(ownerDoors().map((d) => d.door)).toEqual(['dashboard', 'imessage', 'sms', 'call', 'email', 'teams']);
  });
});

describe('replyGoesElsewhere for the main agent', () => {
  const answer = (address: unknown): boolean => {
    const ctx = openTurnContext('primary');
    ctx.address = address as never;
    try {
      return replyGoesElsewhere('primary');
    } finally {
      endTurnContext('primary');
    }
  };

  it('true when the turn answers a contact or another agent, false when it answers the owner, a notice or the engine', () => {
    expect(answer(CONTACT)).toBe(true);
    expect(answer(PEER)).toBe(true);
    expect(answer(OWNER_SELF)).toBe(false);
    expect(answer({ kind: 'notification', isOwner: false, senderId: null, inboundChannel: 'email', name: '' })).toBe(false);
    expect(answer({ kind: 'engine', isOwner: false, senderId: null, inboundChannel: null, name: '' })).toBe(false);
  });

  it('false outside a turn', () => {
    expect(replyGoesElsewhere('primary')).toBe(false);
  });
});

describe('ownerWroteAfter', () => {
  const MIN = 60_000;
  const T = Date.UTC(2026, 0, 1, 12);

  // A stored row with its write time set by hand (epoch milliseconds).
  const at = (id: string, atMs: number): string => {
    mockDb.current!.prepare('UPDATE messages SET created_at = ? WHERE id = ?').run(atMs, id);
    return id;
  };
  const ownerRow = (words: string, atMs: number): string => at(insertMessage({
    agentId: 'primary', role: 'user', content: words, channel: 'imessage', senderId: '+15550009999', authorized: true,
    inboundMeta: JSON.stringify({ channel: 'imessage', authorized: true, sender: '+15550009999', relation: 'owner' }),
  }).id, atMs);
  const contactRow = (atMs: number): string => at(insertMessage({
    agentId: 'primary', role: 'user', content: inboundIMessageText(false, '+15550001111', 'is he free'),
    channel: 'imessage', senderId: '+15550001111', authorized: true,
    inboundMeta: JSON.stringify({ channel: 'imessage', authorized: true, sender: '+15550001111', relation: 'known_contact' }),
  }).id, atMs);
  const mailNotice = (): void => {
    insertMessage({
      agentId: 'primary', role: 'user', content: 'a deal closed', channel: 'email', senderId: 'deals@example.com',
      inboundMeta: JSON.stringify({ channel: 'email', sender: 'deals@example.com' }),
    });
  };

  it('gives his own rows to this agent after the time, oldest first, and never a contact\'s', () => {
    const ten = ownerRow('call me back', T + 10 * MIN);
    ownerRow('and bring the file', T + 30 * MIN);
    contactRow(T + 5 * MIN);
    expect(ownerWroteAfter('primary', T, { limit: 1 }))
      .toEqual([{ id: ten, atMs: T + 10 * MIN, channel: 'imessage', words: 'call me back' }]);
  });

  it('does not return a row written exactly at the time', () => {
    ownerRow('at the line', T);
    const later = ownerRow('after it', T + MIN);
    expect(ownerWroteAfter('primary', T, { limit: 5 }).map((r) => r.id)).toEqual([later]);
  });

  it('newestFirst gives the newest of his rows first', () => {
    const ten = ownerRow('first', T + 10 * MIN);
    const thirty = ownerRow('later', T + 30 * MIN);
    contactRow(T + 20 * MIN);
    expect(ownerWroteAfter('primary', T, { limit: 3, newestFirst: true })).toEqual([
      { id: thirty, atMs: T + 30 * MIN, channel: 'imessage', words: 'later' },
      { id: ten, atMs: T + 10 * MIN, channel: 'imessage', words: 'first' },
    ]);
  });

  it('a flood of mail notices newer than his row does not hide him', () => {
    const his = ownerRow('call me', T);
    for (let i = 0; i < 600; i++) mailNotice();
    mockDb.current!.prepare('UPDATE messages SET created_at = ? WHERE channel = ?').run(T + MIN, 'email');
    expect(ownerWroteAfter('primary', T - MIN, { limit: 1, newestFirst: true }).map((r) => r.id)).toEqual([his]);
  });
});

describe("the doors' history of sends he did not ask for", () => {
  const MIN = 60_000;
  const HOUR = 3_600_000;

  // The ledger's own UTC text for an instant: the shape `datetime('now')` writes.
  const utc = (ms: number): string => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
  const turn = (n: number, source: string | null): void => {
    mockDb.current!.prepare(
      `INSERT INTO turns (agent_id, turn_number, kind, subject_kind, source_message_id, answered, effectful_calls, started_at)
       VALUES ('primary', ?, NULL, 'none', ?, 0, 0, ?)`,
    ).run(n, source, utc(Date.now() - HOUR));
  };
  const send = (id: string, turnNumber: number, atMs: number, outcome = 'delivered'): void => {
    mockDb.current!.prepare(
      `INSERT INTO deliveries (id, agent_id, turn_number, tool, channel, recipient_id, outcome, created_at)
       VALUES (?, 'primary', ?, 'imessage_send', 'imessage', '+15550009999', ?, ?)`,
    ).run(id, turnNumber, outcome, utc(atMs));
  };
  const hisRow = (atMs: number): string => {
    const id = insertMessage({
      agentId: 'primary', role: 'user', content: 'ok', channel: 'imessage', senderId: '+15550009999', authorized: true,
      inboundMeta: JSON.stringify({ channel: 'imessage', authorized: true, sender: '+15550009999', relation: 'owner' }),
    }).id;
    mockDb.current!.prepare('UPDATE messages SET created_at = ? WHERE id = ?').run(atMs, id);
    return id;
  };
  const noticeAt = (atMs: number): void => {
    const id = insertMessage({
      agentId: 'primary', role: 'user', content: 'a deal closed', channel: 'email', senderId: 'deals@example.com',
      inboundMeta: JSON.stringify({ channel: 'email', sender: 'deals@example.com' }),
    }).id;
    mockDb.current!.prepare('UPDATE messages SET created_at = ? WHERE id = ?').run(atMs, id);
  };
  const history = (door: string): string => ownerDoors().find((d) => d.door === door)?.history ?? '';

  it('two unprompted sends, one of them answered, give the count and the answer time', () => {
    ownerOnIMessage(); switchOn();
    const now = Date.now();
    turn(1, null);
    send('d1', 1, now - 3 * HOUR);
    send('d2', 1, now - 1 * HOUR);
    hisRow(now - 3 * HOUR + 20 * MIN);
    expect(history('imessage')).toBe('he answered 1 of 2 in about 20 minutes');
  });

  it('a newer failed send names its instant instead', () => {
    ownerOnIMessage(); switchOn();
    const now = Date.now();
    turn(1, null);
    send('d1', 1, now - 3 * HOUR);
    send('d2', 1, now - 1 * HOUR);
    hisRow(now - 3 * HOUR + 20 * MIN);
    send('d3', 1, now - 30 * MIN, 'failed');
    expect(history('imessage')).toMatch(/^last send to him failed at /);
  });

  it('a send that answered his own message is not counted', () => {
    ownerOnIMessage(); switchOn();
    const now = Date.now();
    turn(1, null);
    send('d1', 1, now - 3 * HOUR);
    const asked = hisRow(now - 2 * HOUR);
    turn(2, asked);
    send('d2', 2, now - 100 * MIN);
    expect(history('imessage')).toBe('he answered 1 of 1 in about 60 minutes');
  });

  it('one door render reads his messages once, however many sends and notices arrived', () => {
    ownerOnIMessage(); switchOn();
    const newest = Date.now() - 11 * HOUR;
    turn(1, null);
    for (let i = 0; i < 50; i++) send(`d${i}`, 1, newest - (49 - i) * HOUR);
    hisRow(newest + 20 * MIN);
    for (let i = 0; i < 600; i++) noticeAt(newest + MIN);
    const before = reads.calls;
    expect(history('imessage')).toBe('he answered 1 of 50 in about 20 minutes');
    expect(reads.calls - before).toBe(1);
  });
});