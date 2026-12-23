// On a turn that answers someone other than the owner, the agent is told who it is to that person: the owner's
// assistant, not the owner. The same words on every channel, and on a later turn that serves that person's request.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../../db/connection.js', () => ({ getDb: () => mockDb.current!, getDbPath: () => ':memory:', closeDb: vi.fn() }));
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => undefined }));

import { runMigrations } from '../../../db/migrations.js';
import { openTurnContext, endTurnContext } from '../../turn-context.js';
import { clearPlatformConfigCache } from '../../../config/platform.js';
import { insertMessage } from '../../../memory/message-store.js';
import '../../../prompt/registry/entries.js';
import { getMessageEntries } from '../../../prompt/registry/registry.js';

const AGENT = 'primary';
const FRIEND = '+15550002222';
const WHO = 'You answer as Helper, Robin\'s assistant.';
const entry = getMessageEntries().find((e) => e.id === 'msg.turn-context')!;

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  mockDb.current.prepare(`INSERT INTO agents (id, name) VALUES (?, 'Helper')`).run(AGENT);
  for (const [key, value] of [['primary_agent_id', AGENT], ['primary_agent_name', 'Helper'], ['owner_name', 'Robin']]) {
    mockDb.current.prepare('INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)').run(key, value);
  }
  clearPlatformConfigCache();
});

afterEach(() => {
  endTurnContext(AGENT);
  mockDb.current?.close();
  mockDb.current = null;
  clearPlatformConfigCache();
});

/** The turn context the main agent reads on a turn from this sender over this channel. */
function turnText(channel: string, isOwner: boolean, engine = false): string {
  const live = openTurnContext(AGENT);
  const address = { kind: engine ? 'engine' : 'person', isOwner, senderId: isOwner ? null : FRIEND, inboundChannel: channel, name: isOwner ? 'Robin' : 'Friend', deliveryChannel: channel };
  live.address = address as never;
  if (engine) {
    const id = insertMessage({ agentId: AGENT, role: 'user', channel: 'imessage', senderId: FRIEND, authorized: true, content: 'Can you make it on Saturday?' }).id;
    live.root = { kind: 'ask', id, sourceMessageId: id, conversationId: null };
  }
  const counterparty = { kind: 'user', name: address.name, relation: isOwner ? 'owner' : 'known_contact', channel, senderId: address.senderId, threadId: null, senderIsAgent: false };
  return JSON.stringify((entry.render as (c: unknown) => unknown)({
    agentId: AGENT, isPrimary: true, ownerName: 'Robin', inboundChannel: null, lastUserContent: '', lastUserMessageContent: '', replyDestination: null, db: mockDb.current,
    turnContext: { counterparty, address, isEngineTurn: engine, isNotificationTurn: false },
  }) ?? '');
}

describe('a contact is answered as the owner\'s assistant', () => {
  it.each(['imessage', 'sms', 'email', 'teams', 'phone'])('a turn from a contact by %s says who the agent is to them', (channel) => {
    expect(turnText(channel, false)).toContain(WHO);
  });

  it('an engine turn that serves a contact\'s request says it too', () => {
    expect(turnText('imessage', false, true)).toContain(WHO);
  });

  it('the owner\'s own turn does not', () => {
    expect(turnText('dashboard', true)).not.toContain(WHO);
  });
});
