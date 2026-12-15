// The sharing level the owner saved for a person reaches the agent on EVERY caller's turn, not only on
// iMessage: the turn's person header says it, and one function words every level. And every main-agent turn
// that serves someone else carries the owner's own situation, while the bridge line belongs to the owner's turn.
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
vi.mock('../../../services/imessage-bridge.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), isIMBridgeRunning: () => live.bridge }));
vi.mock('../../../services/imessage-health.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), messagesReadNow: () => true, imsgMayControl: () => true }));

// Deep callers (the registry's per-turn render, the door list) bind the real bridge module, and a
// module mock alone does not answer them. Wire the same flag into the real export as well.
const bridgeReal = await vi.importActual<{ isIMBridgeRunning: () => boolean }>('../../../services/imessage-bridge.js');
vi.spyOn(bridgeReal, 'isIMBridgeRunning').mockImplementation(() => live.bridge);

import { runMigrations } from '../../../db/migrations.js';
import { openTurnContext, endTurnContext } from '../../turn-context.js';
import { clearPlatformConfigCache, getOwnerName } from '../../../config/platform.js';
import { sharingWords } from '../../../services/safe-senders.js';
import { insertMessage } from '../../../memory/message-store.js';
import { renderInstant } from '../../../memory/message-stamp.js';
import '../../../prompt/registry/entries.js';
import { getMessageEntries } from '../../../prompt/registry/registry.js';

const setConfig = (key: string, value: string): void => {
  mockDb.current!.prepare('INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)').run(key, value);
};

let tmpDir: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-reach-'));
  mockDb.current = new Database(path.join(tmpDir, 'dojo.db'));
  mockDb.current.pragma('foreign_keys = ON');
  runMigrations();
  mockDb.current.prepare(`INSERT INTO agents (id, name) VALUES ('primary', 'Agent')`).run();
  setConfig('primary_agent_id', 'primary');
  setConfig('embedding_config', JSON.stringify({ provider: 'ollama', model: 'old-embedder' }));
  setConfig('imessage_approved_senders', JSON.stringify([
    { address: '+15550001111', name: 'Coordinator', description: 'spring campaign', is_primary: false, sharing_level: 'project_only' },
  ]));
  setConfig('twilio_voice_approved_callers', JSON.stringify([
    { address: '+15550002222', name: 'Friend', is_primary: false, sharing_level: 'cautious' },
  ]));
  clearPlatformConfigCache();
  // Nothing leaves the process: a fixed vector answers any embedding ask this path might make.
  vi.stubGlobal('fetch', async () => ({
    ok: true,
    status: 200,
    json: async () => ({ embedding: [1, 0, 0, 0, 0.01] }),
    text: async () => '',
  } as unknown as Response));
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

/** The rendered turn context for a turn, with the live turn carrying the same address. */
function turnText(cp: Record<string, unknown> | null, address: Record<string, unknown>, opts: { ownerWishes?: string[]; isNotificationTurn?: boolean; isEngineTurn?: boolean; engineIntent?: string } = {}): string {
  openTurnContext('primary').address = address as never;
  const ctx = {
    agentId: 'primary',
    isPrimary: true,
    ownerName: getOwnerName(),
    inboundChannel: null,
    lastUserContent: '',
    lastUserMessageContent: '',
    replyDestination: null,
    db: mockDb.current,
    ...(opts.ownerWishes ? { ownerWishes: opts.ownerWishes } : {}),
    turnContext: {
      counterparty: cp, address, isEngineTurn: opts.isEngineTurn ?? false, isNotificationTurn: opts.isNotificationTurn ?? false,
      ...(opts.engineIntent ? { engineIntent: opts.engineIntent } : {}),
    },
  };
  return JSON.stringify((entry.render as (c: unknown) => unknown)(ctx) ?? '');
}

const COORDINATOR = { kind: 'user', name: 'Coordinator', relation: 'known_contact', channel: 'imessage', senderId: '+15550001111', threadId: null, senderIsAgent: false };
const COORDINATOR_ADDRESS = { kind: 'person', isOwner: false, senderId: '+15550001111', inboundChannel: 'imessage', name: 'Coordinator', deliveryChannel: 'imessage' };

const FRIEND = { kind: 'user', name: 'Friend', relation: 'known_contact', channel: 'phone', senderId: '+15550002222', threadId: null, senderIsAgent: false };
const FRIEND_ADDRESS = { kind: 'person', isOwner: false, senderId: '+15550002222', inboundChannel: 'phone', name: 'Friend', deliveryChannel: 'phone' };

const GUEST = { kind: 'user', name: 'Guest', relation: 'third_party', channel: 'imessage', senderId: '+15550007777', threadId: null, senderIsAgent: false };
const GUEST_ADDRESS = { kind: 'person', isOwner: false, senderId: '+15550007777', inboundChannel: 'imessage', name: 'Guest', deliveryChannel: 'imessage' };

const OWNER = { kind: 'user', name: 'Owner', relation: 'owner', channel: 'dashboard', senderId: null, threadId: null, senderIsAgent: false };
const OWNER_ADDRESS = { kind: 'person', isOwner: true, senderId: null, inboundChannel: 'dashboard', name: 'Owner', deliveryChannel: 'dashboard' };

describe('a contact turn is told the sharing level the owner saved', () => {
  it('an iMessage contact turn carries their saved Project Only, with the project', () => {
    const text = turnText(COORDINATOR, COORDINATOR_ADDRESS);
    expect(text).toContain('Sharing with this person: Project Only (spring campaign): speak only about that project.');
  });

  it('a phone caller turn carries their saved Be Cautious, which iMessage never told a caller before', () => {
    const text = turnText(FRIEND, FRIEND_ADDRESS);
    expect(text).toContain('Sharing with this person: Be Cautious:');
  });

  it('a person on no list is held to the least: Don\'t Over-Share', () => {
    const text = turnText(GUEST, GUEST_ADDRESS);
    expect(text).toContain('Sharing with this person: Don\'t Over-Share:');
  });

  it('the owner\'s own turn carries no sharing line', () => {
    const text = turnText(OWNER, OWNER_ADDRESS);
    expect(text).not.toContain('Sharing with this person');
  });

  it('one function words the levels, and its two standing sentences are exact', () => {
    expect(sharingWords('open_book')).toBe('Open Book: you may share freely.');
    expect(sharingWords('dont_overshare')).toBe(
      'Don\'t Over-Share: share what is asked and what is directly relevant; do not volunteer the rest. Hold back credentials, financials, and anything explicitly marked confidential.',
    );
  });
});

describe('a turn that serves someone else knows the owner and what was raised', () => {
  afterEach(() => { vi.useRealTimers(); });

  const NOW = Date.parse('2026-12-10T16:20:00.000Z');
  const MIN = 60_000;
  const OWNER_IM = { address: '+15550009999', name: 'Owner', is_primary: true, sharing_level: 'open_book' };
  const COORDINATOR_IM = (level: string): object => ({ address: '+15550001111', name: 'Coordinator', description: 'spring campaign', is_primary: false, sharing_level: level });

  /** The saved iMessage list: the owner himself and the Coordinator at a chosen sharing level. */
  const imList = (level: string): void => {
    setConfig('imessage_approved_senders', JSON.stringify([OWNER_IM, COORDINATOR_IM(level)]));
  };

  /** The whole calendar line the stored read says at the held clock. */
  const CAL_LINE = `Calendar now: Quarterly review until ${renderInstant(NOW + 40 * MIN)}; next: nothing in the next 7 days (read 5 min ago).`;

  /** The iMessage box: the switch on, the owner Out and reachable on iMessage, his calendar read five
   *  minutes ago, one message from him, and the clock held at that minute so every age and instant is exact. */
  const iMessageBox = (level = 'open_book'): void => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(NOW));
    setConfig('initiative', 'on');
    setConfig('user_presence', 'away');
    imList(level);
    live.bridge = true;
    setConfig('owner_calendar', JSON.stringify({
      readAt: NOW - 5 * MIN, connected: true, failed: false,
      items: [{ key: 'quarterly review|2026-12-10T16:00:00.000Z', title: 'Quarterly review', startISO: '2026-12-10T16:00:00.000Z', endISO: '2026-12-10T17:00:00.000Z', allDay: false }],
    }));
    const id = insertMessage({
      agentId: 'primary', role: 'user', content: 'in a review, back at noon', channel: 'imessage', senderId: '+15550009999', authorized: true,
      inboundMeta: JSON.stringify({ channel: 'imessage', authorized: true, sender: '+15550009999', relation: 'owner' }),
    }).id;
    mockDb.current!.prepare('UPDATE messages SET created_at = ? WHERE id = ?').run(NOW - 10 * MIN, id);
  };

  /** A SQLite second-resolution timestamp for a moment of the held clock. */
  const sqlTime = (ms: number): string => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');

  /** A raise told to the owner an hour before the held clock. */
  const toldRaise = (id: string, topic: string): void => {
    mockDb.current!.prepare(
      `INSERT INTO raises (id, agent_id, topic, refs, state, channel, why, turn_number, created_at)
       VALUES (?, 'primary', ?, '[]', 'told', 'imessage', 'costly', NULL, ?)`,
    ).run(id, topic, sqlTime(NOW - 60 * MIN));
  };

  /** A turn with no message behind it, and the iMessage send to the owner it delivered. */
  const sentFromTurn = (id: string, turnNumber: number): void => {
    mockDb.current!.prepare(
      `INSERT INTO turns (agent_id, turn_number, kind, subject_kind, source_message_id, answered, effectful_calls, started_at)
       VALUES ('primary', ?, NULL, 'none', NULL, 0, 0, datetime('now'))`,
    ).run(turnNumber);
    mockDb.current!.prepare(
      `INSERT INTO deliveries (id, agent_id, turn_number, tool, channel, recipient_id, outcome)
       VALUES (?, 'primary', ?, 'imessage_send', 'imessage', '+15550009999', 'delivered')`,
    ).run(id, turnNumber);
  };

  const PEER = { kind: 'agent', name: 'peer-agent', relation: 'agent', channel: 'a2a', senderId: 'peer-agent', threadId: null, senderIsAgent: false };
  const PEER_ADDRESS = { kind: 'agent', isOwner: false, senderId: 'peer-agent', inboundChannel: 'a2a', name: 'peer-agent', deliveryChannel: 'dashboard' };
  const NOTICE_ADDRESS = { kind: 'notification', isOwner: false, senderId: null, inboundChannel: 'email', name: '' };
  const ENGINE_ADDRESS = { kind: 'engine', isOwner: false, senderId: null, inboundChannel: 'dashboard', name: '' };

  it('a contact turn says where the owner is, what his calendar says now, which door reaches him, and what he said about being told', () => {
    iMessageBox();
    const text = turnText(COORDINATOR, COORDINATOR_ADDRESS, { ownerWishes: ['- (from chat) I am busy until 4 today'] });
    expect(text).toContain(`[${getOwnerName()} now]`);
    expect(text).toContain('Out: not looking at the dashboard.');
    expect(text).toContain('Acting on your own: on.');
    expect(text).toContain('Calendar now: Quarterly review until');
    expect(text).toContain('in a review, back at noon');
    expect(text).toContain('- iMessage text:');
    expect(text).toContain('I am busy until 4 today');
    expect(text).not.toContain('iMessage bridge:');
  });

  it('with the switch off the block says he turned it off, keeps one door, and still names the contact', () => {
    iMessageBox();
    setConfig('initiative', 'off');
    const text = turnText(COORDINATOR, COORDINATOR_ADDRESS);
    expect(text).toContain('Acting on your own: off (the owner\'s switch).');
    expect(text.match(/- (Dashboard|iMessage text|Mail|Phone call):/g)).toHaveLength(1);
    expect(text).toContain('Sharing with this person:');
  });

  it('the owner\'s own turn carries the bridge line and no block about himself', () => {
    iMessageBox();
    const text = turnText(OWNER, OWNER_ADDRESS);
    expect(text).not.toContain(`[${getOwnerName()} now]`);
    expect(text).toContain('iMessage bridge: on');
  });

  it('an agent turn gets no bridge line and no door to the owner', () => {
    iMessageBox();
    setConfig('initiative', 'off');
    live.bridge = true;
    const text = turnText(PEER, PEER_ADDRESS);
    expect(text).not.toContain('iMessage bridge:');
    expect(text).not.toContain('- iMessage text:');
    expect(text).not.toContain('- Mail:');
    expect(text).not.toContain('- Phone call:');
  });

  it('a notice turn carries the whole calendar line', () => {
    iMessageBox();
    const text = turnText(null, NOTICE_ADDRESS, { isNotificationTurn: true });
    expect(text).toContain(`[${getOwnerName()} now]`);
    expect(text).toContain(CAL_LINE);
  });

  it('a raise told this week shows on the owner\'s turn and an Open Book contact\'s turn, and nowhere below that', () => {
    iMessageBox();
    toldRaise('r1', 'Shoot moved up to 12 March');
    const own = turnText(OWNER, OWNER_ADDRESS);
    expect(own).toContain(`[What you brought ${getOwnerName()} lately]`);
    expect(own).toContain('Shoot moved up to 12 March');
    imList('project_only');
    const coord = turnText(COORDINATOR, COORDINATOR_ADDRESS);
    expect(coord).not.toContain('[What you brought');
    expect(coord).not.toContain('Shoot moved up to 12 March');
    imList('open_book');
    expect(turnText(COORDINATOR, COORDINATOR_ADDRESS)).toContain('Shoot moved up to 12 March');
  });

  it('a send the owner never raised shows on his next turn as sent with imessage_send', () => {
    iMessageBox();
    sentFromTurn('d1', 41);
    const own = turnText(OWNER, OWNER_ADDRESS);
    expect(own).toContain(`[What you brought ${getOwnerName()} lately]`);
    expect(own).toContain('sent with imessage_send, no raise recorded.');
  });

  it('a look turn carries neither the owner-now block nor what was brought lately', () => {
    iMessageBox();
    toldRaise('r1', 'Shoot moved up to 12 March');
    const text = turnText(null, ENGINE_ADDRESS, { isEngineTurn: true, engineIntent: 'look' });
    expect(text).not.toContain(`[${getOwnerName()} now]`);
    expect(text).not.toContain('What you brought');
    expect(text).not.toContain('Shoot moved up to 12 March');
  });

  it('a scheduler engine turn still carries the owner-now block', () => {
    iMessageBox();
    const text = turnText(null, ENGINE_ADDRESS, { isEngineTurn: true, engineIntent: 'scheduler' });
    expect(text).toContain(`[${getOwnerName()} now]`);
  });
});
