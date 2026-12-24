// The turn of a contact below Open Book is shown only its own conversation's open work; the owner's turns and
// turns serving nobody are shown the open work of the other conversations too.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => {
    if (!mockDb.current) throw new Error('test DB not initialized');
    return mockDb.current;
  },
  getDbPath: () => ':memory:',
  closeDb: vi.fn(),
}));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => undefined }));

import { runMigrations } from '../../db/migrations.js';
import { openTurnContext, endTurnContext } from '../../agent/turn-context.js';
import { buildOpenWorkInjection } from '../obligations.js';

const AGENT = 'agent-b10d';
const COORDINATOR = '+15550001111';

let tmpDir: string;

function seedObligation(id: string, conversationId: string, title: string): void {
  const openedAt = Date.now();
  mockDb.current!.prepare(`
    INSERT INTO work (id, kind, agent_id, requester, requester_id, conversation_id,
                      root_kind, root_id, state, intent, wakes, closes_thread,
                      title, opened_at, updated_at, provenance)
    VALUES (?, ?, ?, 'owner', 'owner', ?, 'message', ?, 'open', ?, 1, 0, ?, ?, ?, 'live')
  `).run(id, 'commitment', AGENT, conversationId, `root-${id}`, 'commitment', title, openedAt, openedAt);
}

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-open-work-scope-'));
  mockDb.current = new Database(path.join(tmpDir, 'dojo.db'));
  mockDb.current.pragma('foreign_keys = ON');
  runMigrations();
  const db = mockDb.current;
  db.prepare("INSERT INTO agents (id, name, status, session_started_at) VALUES (?, 'B10d', 'idle', '1970-01-01')").run(AGENT);
  db.prepare("INSERT INTO config (key, value) VALUES ('embedding_config', ?)")
    .run(JSON.stringify({ provider: 'ollama', model: 'old-embedder' }));
  db.prepare('INSERT INTO config (key, value) VALUES (?, ?)').run('imessage_approved_senders', JSON.stringify([
    { address: COORDINATOR, name: 'Coordinator', description: 'spring campaign', is_primary: false, sharing_level: 'project_only' },
    { address: '+15550009999', name: 'Owner', is_primary: true, sharing_level: 'open_book' },
    { address: '+15550003333', name: 'Friend', is_primary: false, sharing_level: 'dont_overshare' },
  ]));
  for (const conv of ['conv-po', 'conv-other']) {
    db.prepare(`INSERT INTO conversations (id, agent_id, channel, counterparty_id, created_at)
                VALUES (?, ?, 'imessage', ?, datetime('now'))`).run(conv, AGENT, conv);
  }
  seedObligation('cmt:mine', 'conv-po', 'send the shoot schedule');
  seedObligation('cmt:theirs', 'conv-other', 'certified letter to the HOA');
});

afterEach(() => {
  endTurnContext(AGENT);
  mockDb.current?.close();
  mockDb.current = null;
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe("a contact's turn is shown only the open work of its own conversation", () => {
  it.each([['Project Only', COORDINATOR], ["Don't Over-Share", '+15550003333']])('a %s contact turn is shown its own conversation row and no other', (_level, sender) => {
    const ctx = openTurnContext(AGENT);
    ctx.address = { kind: 'person', isOwner: false, senderId: sender, inboundChannel: 'imessage', name: 'x' } as never;
    ctx.conversationId = 'conv-po';
    for (let i = 0; i < 4; i++) seedObligation(`cmt:more-${i}`, 'conv-other', `errand ${i}`);
    const block = buildOpenWorkInjection(AGENT, 'conv-po')!;
    expect(block).toContain('send the shoot schedule');
    expect(block).not.toContain('certified letter');
    expect(block, 'what is withheld is not counted either').not.toContain('not shown');
  });

  it("the owner's turn is shown the other conversations' rows too", () => {
    const ctx = openTurnContext(AGENT);
    ctx.address = { kind: 'person', isOwner: true, senderId: COORDINATOR, inboundChannel: 'imessage', name: 'Coordinator' } as never;
    const block = buildOpenWorkInjection(AGENT, 'conv-po')!;
    expect(block).toContain('send the shoot schedule');
    expect(block).toContain('certified letter to the HOA');
  });

  it('a turn with no open turn context is shown the other conversations rows too', () => {
    const block = buildOpenWorkInjection(AGENT, 'conv-po')!;
    expect(block).toContain('send the shoot schedule');
    expect(block).toContain('certified letter to the HOA');
  });
});
