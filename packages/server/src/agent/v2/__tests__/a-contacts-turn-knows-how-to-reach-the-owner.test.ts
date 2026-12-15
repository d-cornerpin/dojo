// The sharing level the owner saved for a person reaches the agent on EVERY caller's turn, not only on
// iMessage: the turn's person header says it, and one function words every level.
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

import { runMigrations } from '../../../db/migrations.js';
import { openTurnContext, endTurnContext } from '../../turn-context.js';
import { clearPlatformConfigCache, getOwnerName } from '../../../config/platform.js';
import { sharingWords } from '../../../services/safe-senders.js';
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

/** The rendered turn context for a person's turn, with the live turn carrying the same address. */
function turnText(cp: Record<string, unknown>, address: Record<string, unknown>): string {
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
    turnContext: { counterparty: cp, address, isEngineTurn: false, isNotificationTurn: false },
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
