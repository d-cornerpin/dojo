// A promise whose time came due wakes the main agent on an engine turn. The turn says what woke it, carries the
// owner's situation and the tell behind the promise, and on a one-door box says plainly that nothing reaches him out there.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../../db/connection.js', () => ({
  getDb: () => {
    if (!mockDb.current) throw new Error('test DB not initialized');
    return mockDb.current;
  },
  getDbPath: () => ':memory:',
  closeDb: vi.fn(),
}));
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => undefined }));

const live = vi.hoisted(() => ({ bridge: false }));
vi.mock('../../../services/imessage-bridge.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  isIMBridgeRunning: () => live.bridge,
}));
vi.mock('../../../services/imessage-health.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  messagesReadNow: () => true,
  imsgMayControl: () => true,
}));

// Deep callers (the door list behind the owner-now block) bind the real bridge module, and a module mock
// alone does not answer them. Wire the same flag into the real export as well.
const bridgeReal = await vi.importActual<{ isIMBridgeRunning: () => boolean }>('../../../services/imessage-bridge.js');
vi.spyOn(bridgeReal, 'isIMBridgeRunning').mockImplementation(() => live.bridge);

import { runMigrations } from '../../../db/migrations.js';
import { openTurnContext, endTurnContext } from '../../turn-context.js';
import { clearPlatformConfigCache, getOwnerName } from '../../../config/platform.js';
import { insertEngineEventIfAbsent } from '../../../memory/message-store.js';
import { renderInstant } from '../../../memory/message-stamp.js';
import '../../../prompt/registry/entries.js';
import { getMessageEntries } from '../../../prompt/registry/registry.js';

const setConfig = (key: string, value: string): void => {
  mockDb.current!.prepare('INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)').run(key, value);
};

let tmpDir: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'dojo-due-'));
  mockDb.current = new Database(path.join(tmpDir, 'dojo.db'));
  mockDb.current.pragma('foreign_keys = ON');
  runMigrations();
  mockDb.current.prepare(`INSERT INTO agents (id, name) VALUES ('primary', 'Agent')`).run();
  setConfig('primary_agent_id', 'primary');
  setConfig('embedding_config', JSON.stringify({ provider: 'ollama', model: 'old-embedder' }));
  clearPlatformConfigCache();
  // Nothing leaves the process: a fixed vector answers any embedding ask this path might make.
  vi.stubGlobal('fetch', (async () => ({
    ok: true,
    status: 200,
    json: async () => ({ embedding: [1, 0, 0, 0, 0.01] }),
    text: async () => '',
  })) as unknown as typeof fetch);
  live.bridge = false;
});

afterEach(() => {
  endTurnContext('primary');
  vi.unstubAllGlobals();
  mockDb.current?.close();
  mockDb.current = null;
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

const entry = getMessageEntries().find((e) => e.id === 'msg.turn-context')!;

const MIN = 60_000;
const NOW = Date.parse('2026-12-10T12:05:00.000Z'); // the clock held at 12:05
const MEETING_END = NOW - 5 * MIN; // the review ended at 12:00
const MADE = NOW - 41 * MIN; // the tell and the promise, 11:24

const PROMISE = 'Get the decision on moving the shoot and tell the coordinator';
const TOPIC = 'Shoot moved up to 12 Mar; permit is for the 20th';
const WHY = 'Costly and must be filed today; a text he can read where he is';

const OWNER_IM = { address: '+15550009999', name: 'Owner', is_primary: true, sharing_level: 'open_book' };
const COORDINATOR_IM = {
  address: '+15550001111', name: 'Coordinator', description: 'spring campaign', is_primary: false, sharing_level: 'project_only',
};

// An engine turn carries a user-shaped counterparty, and the trigger header renders only when the turn has one.
const ENGINE_CP = {
  kind: 'user', name: 'Owner', relation: 'owner', channel: 'dashboard', senderId: null, threadId: null, senderIsAgent: false,
};
const ENGINE_ADDRESS = { kind: 'engine', isOwner: false, senderId: null, inboundChannel: 'dashboard', name: '', deliveryChannel: 'dashboard' };

/** The rendered turn context of the turn the due event starts, on the live turn with the engine address. */
function turnText(engineEventKeepFullId: string): string {
  openTurnContext('primary').address = ENGINE_ADDRESS as never;
  const ctx = {
    agentId: 'primary',
    isPrimary: true,
    ownerName: getOwnerName(),
    inboundChannel: null,
    lastUserContent: '',
    lastUserMessageContent: '',
    replyDestination: null,
    db: mockDb.current,
    turnContext: {
      counterparty: ENGINE_CP,
      address: ENGINE_ADDRESS,
      isEngineTurn: true,
      isNotificationTurn: false,
      engineIntent: 'promise_due',
      engineEventKeepFullId,
    },
  };
  return JSON.stringify((entry.render as (c: unknown) => unknown)(ctx) ?? '');
}

describe('a promise that came due brings the agent back to decide again', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  /** A SQLite second-resolution timestamp for a moment of the held clock. */
  const sqlTime = (ms: number): string => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');

  /** The box the promise fell due on: switch on, the owner Out with iMessage live, his calendar read five
   *  minutes ago with the review that ended at noon, the 11:24 tell, the promise made at 11:24, and its due event. */
  const seed = (): string => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(NOW));
    setConfig('initiative', 'on');
    setConfig('user_presence', 'away');
    setConfig('imessage_approved_senders', JSON.stringify([OWNER_IM, COORDINATOR_IM]));
    live.bridge = true;
    setConfig('owner_calendar', JSON.stringify({
      readAt: NOW - 5 * MIN,
      connected: true,
      failed: false,
      items: [{
        key: `quarterly review|${new Date(MEETING_END - 30 * MIN).toISOString()}`,
        title: 'Quarterly review',
        startISO: new Date(MEETING_END - 30 * MIN).toISOString(),
        endISO: new Date(MEETING_END).toISOString(),
        allDay: false,
      }],
    }));
    mockDb.current!.prepare(
      `INSERT INTO raises (id, agent_id, topic, refs, state, channel, why, turn_number, created_at)
       VALUES ('r1', 'primary', ?, '[]', 'told', 'imessage', ?, NULL, ?)`,
    ).run(TOPIC, WHY, sqlTime(MADE));
    // The open promise as a reset case writes one, made at 11:24 and due at the held clock.
    mockDb.current!.prepare(
      `INSERT INTO work (id, kind, agent_id, requester, requester_id, root_kind, root_id, state, intent, wakes,
          closes_thread, title, next_attempt_at, opened_at, updated_at)
        VALUES ('cmt:shoot', 'commitment', 'primary', 'agent', 'primary', 'commitment', 'turn:1', 'open', 'commitment', 0, 0, ?, ?, ?, ?)`,
    ).run(PROMISE, NOW, MADE, MADE);
    const event = insertEngineEventIfAbsent({
      agentId: 'primary',
      content: `[SOURCE: PROMISE DUE] ${PROMISE} (made ${renderInstant(MADE)}, due ${renderInstant(NOW)})`,
      originIntent: 'promise_due',
      work: { taskId: 'cmt:shoot', runId: null, rootKind: null, rootId: null },
    });
    return event!.id;
  };

  it('names the promise that came due as the reason the turn started', () => {
    const text = turnText(seed());
    expect(text).toContain('This turn was started because a promise you recorded came due');
  });

  it('shows the owner now: out, his review over, and iMessage a door that reaches him', () => {
    const text = turnText(seed());
    expect(text).toContain(`[${getOwnerName()} now]`);
    expect(text).toContain('Calendar now: free; next: nothing in the next 7 days (read 5 min ago).');
    expect(text).toContain('- iMessage text:');
  });

  it('reminds the agent what it brought the owner at 11:24, and why it mattered', () => {
    const text = turnText(seed());
    expect(text).toContain(`[What you brought ${getOwnerName()} lately]`);
    expect(text).toContain(`${renderInstant(MADE)} by imessage: ${TOPIC}.`);
    expect(text).toContain('Why: Costly and must be filed today');
  });

  it('on a dashboard-only box says that nothing reaches the owner away from the Dojo', () => {
    const eventId = seed();
    // The owner's iMessage account gone and the bridge down: the dashboard is the only door left.
    setConfig('imessage_approved_senders', JSON.stringify([COORDINATOR_IM]));
    live.bridge = false;
    const text = turnText(eventId);
    expect(text).toContain('Nothing reaches');
    expect(text).toContain('away from the Dojo on this box.');
  });
});
