// Nothing the engine starts by itself competes with a waiting person: while a call with the main agent is
// live the look is not due, and the first tick after the call ends decides again.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
const live = vi.hoisted(() => ({ primary: 'primary' }));

vi.mock('../../db/connection.js', async () => {
  const p = await import('node:path');
  const o = await import('node:os');
  return {
    getDb: () => {
      if (!mockDb.current) throw new Error('test DB not initialized');
      return mockDb.current;
    },
    closeDb: vi.fn(),
    getDbPath: () => p.join((process.env.DOJO_TEST_HOME_ROOT || o.tmpdir()), 'dojo-look-call', 'dojo.db'),
  };
});
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn() }));
vi.mock('../../agent/runtime.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()), getAgentRuntime: () => ({ handleMessage: vi.fn() }),
}));
vi.mock('../../agent/v2/owed.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), armOwedClock: vi.fn() }));

import { runMigrations } from '../../db/migrations.js';
import { insertMessage } from '../../memory/message-store.js';
import { clearPlatformConfigCache } from '../../config/platform.js';
import { lookDue } from '../look/look.js';
import { CallSession, registerCallSession, endCallSession } from '../../twilio/call-session.js';

const T0 = new Date('2026-12-10T12:00:00Z').getTime();
const HOUR = 3_600_000;
const MAX = 6 * HOUR;
const CALL_SID = 'CA901';

const db = (): Database.Database => mockDb.current!;
/** The switch, written the way the dashboard writes it. */
const setInitiative = (value: 'on' | 'off'): void => {
  db().prepare(`INSERT OR REPLACE INTO config (key, value) VALUES ('initiative', ?)`).run(value);
};
/** The switch on and the one call that arms: the first look never replays history, so arming is never due. */
const arm = async (): Promise<void> => {
  setInitiative('on');
  expect(await lookDue(T0), 'the arming call is never due').toBe(false);
};
/** A change: one unapproved mail from a sender the Dojo does not know, inserted after the bed armed. */
const change = (): void => {
  insertMessage({
    agentId: live.primary, role: 'user', channel: 'email', senderId: 'neighbour@example.com', authorized: false,
    content: '[SOURCE: GMAIL NOTIFICATION] notice',
    inboundMeta: JSON.stringify({ channel: 'email', accountKind: 'user', authorized: false, sender: 'neighbour@example.com', emailSubject: 'HOA fine', emailSnippet: 'Got a $250 fine from the HOA about my fence.' }),
  });
};
/** A live call with the main agent, registered with a no-op `send`: its own words go nowhere, only its
 *  liveness is real here. Registered sessions carry the primary agent's id, as every call does. */
const liveCall = (): void => {
  registerCallSession(new CallSession({
    callSid: CALL_SID, streamSid: 'MZ9', direction: 'inbound',
    fromNumber: '+15550001111', toNumber: '+15550002222', send: () => {},
  }));
};

let openCallSid: string | null = null;

beforeEach(() => {
  const d = new Database(':memory:');
  mockDb.current = d;
  runMigrations();
  d.pragma('foreign_keys = ON');
  d.prepare(`INSERT INTO agents (id, name, status, session_started_at) VALUES (?, 'Agent', 'idle', '1970-01-01')`)
    .run(live.primary);
  d.prepare(`INSERT OR REPLACE INTO config (key, value) VALUES ('primary_agent_id', ?)`).run(live.primary);
  clearPlatformConfigCache();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(T0);
});

afterEach(() => {
  if (openCallSid) { endCallSession(openCallSid, 'test'); openCallSid = null; }
  vi.useRealTimers();
  vi.unstubAllGlobals();
  mockDb.current?.close();
  mockDb.current = null;
  clearPlatformConfigCache();
});

describe('the look bed beside a live call', () => {
  it('a live call holds the look, and the tick after the call ends decides again', async () => {
    await arm();
    change();
    liveCall();
    openCallSid = CALL_SID;
    expect(await lookDue(T0 + MAX + 60_000), 'a call with the main agent is live').toBe(false);
    endCallSession(CALL_SID, 'test');
    openCallSid = null;
    expect(await lookDue(T0 + MAX + 60_000), 'the call has ended, so the gap and the change decide').toBe(true);
  });
});
