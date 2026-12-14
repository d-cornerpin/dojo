// The hand-back facts quote the row the serving turn must answer. A contact's stored row is an EXTERNAL
// fence, so a flat 300-character cut slices through the head and drops the END line: the unclosed head
// makes the engine's own following sentences read to the model as outside text, and the agent cannot read
// the message it is told to answer. The quoted words must come back inside a whole fence; plain words
// (the owner) stay quoted as plain words.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../db/connection.js', async () => {
  const os = await import('node:os');
  const path = await import('node:path');
  return {
    getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
    closeDb: vi.fn(),
    getDbPath: () => path.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-hand-back-whole-fence', 'dojo.db'),
  };
});
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn() }));

import { runMigrations } from '../../db/migrations.js';
import { insertMessage } from '../../memory/message-store.js';
import { askIdForMessage } from '../store.js';
import { recordHandBack, handBackFactsFor } from '../hand-back-facts.js';
import { fenceExternal, fenceEnd, fenceRanges } from '../../tools/external-content.js';

const AGENT = 'courier';
const CONTACT = '+12025550100';

// A contact's inbound row, shaped as `inbound-fences.ts` writes it: fenced, addressed to the agent.
const SENTENCE = 'The caterer called and needs the final head count for Saturday by Friday noon.';
const BODY = `${SENTENCE} They also asked whether the side gate can stay unlocked for their delivery van, whether a power outlet is free in the garage for their warmer, and whether the earlier plan of leaving a note under the mat still stands now that this call has replaced it.`;
const CONTACT_ROW = fenceExternal('text message', `a contact (${CONTACT})`, BODY, { addressedToAgent: true });

beforeEach(() => {
  const d = new Database(':memory:');
  d.pragma('foreign_keys = ON');
  mockDb.current = d;
  runMigrations();
  d.pragma('foreign_keys = ON');
  d.prepare(`INSERT INTO agents (id, name, status, session_started_at) VALUES (?, 'Courier', 'idle', '1970-01-01')`).run(AGENT);
  d.prepare(`INSERT INTO conversations (id, agent_id, channel, counterparty_id) VALUES ('conv-im', ?, 'imessage', ?)`).run(AGENT, CONTACT);
  d.prepare(`INSERT INTO conversations (id, agent_id, channel, counterparty_id) VALUES ('conv-dash', ?, 'dashboard', 'owner')`).run(AGENT);
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

/** The root row stored (its ask opens with it), one hand-back recorded: what the turn serving it is told. */
function handedBack(root: { content: string; channel: string; senderId: string; conversationId: string; relation: string }): string {
  insertMessage({
    id: 'm-root', agentId: AGENT, role: 'user', content: root.content, lane: 'owner', channel: root.channel,
    senderId: root.senderId, authorized: true, conversationId: root.conversationId,
    inboundMeta: JSON.stringify({ channel: root.channel, relation: root.relation, sender: root.senderId, authorized: true }),
  } as never);
  recordHandBack({ id: askIdForMessage('m-root'), agent_id: AGENT, turn_number: null, effectful_calls: 0 }, 'boot reconciliation');
  return handBackFactsFor(askIdForMessage('m-root'))!;
}

const AS_CONTACT = { content: CONTACT_ROW, channel: 'imessage', senderId: CONTACT, conversationId: 'conv-im', relation: 'known_contact' };
const AS_OWNER = { content: 'Can you water the plants while we are away?', channel: 'dashboard', senderId: 'owner', conversationId: 'conv-dash', relation: 'owner' };

describe('the hand-back quotes a contact\'s words inside a whole fence', () => {
  it('the quoted contact words sit in one fence that carries its END line', () => {
    expect(BODY.replace(/\s+/g, ' ').trim().length).toBeGreaterThan(300); // the cut bites the body
    const text = handedBack(AS_CONTACT);
    const ranges = fenceRanges(text);
    expect(ranges).toHaveLength(1);
    expect(text).toContain(fenceEnd(ranges[0].kind, ranges[0].code));
  });

  it('the fenced body begins with the contact\'s own first sentence, not the fence head', () => {
    const text = handedBack(AS_CONTACT);
    const [r] = fenceRanges(text);
    expect(text.slice(r.bodyStart, r.bodyEnd).startsWith(SENTENCE)).toBe(true);
  });

  it('the engine\'s own sentences after the quote stand outside every fence', () => {
    const text = handedBack(AS_CONTACT);
    expect(fenceRanges(text)).toHaveLength(1);
    const tail = text.indexOf('Answer it now');
    expect(tail).toBeGreaterThan(-1);
    expect(fenceRanges(text).every((r) => tail >= r.endEnd)).toBe(true);
  });

  it('an owner\'s plain message is quoted as plain words, unchanged', () => {
    const text = handedBack(AS_OWNER);
    expect(text).toContain('"Can you water the plants while we are away?"');
    expect(fenceRanges(text)).toHaveLength(0);
  });
});
