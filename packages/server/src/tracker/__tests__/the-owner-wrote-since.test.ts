// One reader answers "has the owner written anything, to any agent on any channel, since this moment".
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const home = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'owner-wrote-since-'));
vi.stubEnv('DOJO_HOME', home);
const connection = await import('../../db/connection.js');
const migrations = await import('../../db/migrations.js');
const { insertMessage } = await import('../../memory/message-store.js');
const { ownerWroteSince } = await import('../owner-words.js');

const MAIN = 'agent-main';
const FLOOR = Date.now() - 60_000;
let n = 0;

beforeAll(() => {
  migrations.runMigrations();
  const db = connection.getDb();
  db.prepare("INSERT INTO agents (id, name, status, config, classification) VALUES (?, 'main', 'idle', '{}', 'sensei')").run(MAIN);
  db.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('primary_agent_id', ?)").run(MAIN);
});
beforeEach(() => { connection.getDb().prepare('DELETE FROM messages').run(); });
afterAll(() => { connection.closeDb(); vi.unstubAllEnvs(); fs.rmSync(home, { recursive: true, force: true }); });

/** One inbound message row on `channel`, with its inbound meta, written at `createdAt`. */
function write(channel: string, meta: Record<string, unknown>, createdAt: number): string {
  const id = `msg-${++n}`;
  insertMessage({ id, agentId: MAIN, role: 'user', conversationId: `conv-${n}`, channel, authorized: true, content: 'hello',
    inboundMeta: JSON.stringify(meta) });
  connection.getDb().prepare('UPDATE messages SET created_at = ? WHERE id = ?').run(createdAt, id);
  return id;
}

describe('the owner wrote since a moment', () => {
  it('his own message on any channel after the floor counts', () => {
    write('dashboard', { channel: 'dashboard', accountKind: 'agent', authorized: true, relation: 'owner' }, FLOOR + 1000);
    expect(ownerWroteSince(FLOOR)).toBe(true);
  });
  it('a contact\'s message after the floor is not his', () => {
    write('imessage', { channel: 'imessage', accountKind: 'agent', authorized: true, relation: 'known_contact' }, FLOOR + 1000);
    expect(ownerWroteSince(FLOOR)).toBe(false);
  });
  it('an email counts only when the watcher stamped it as the owner\'s at or after the floor', () => {
    const stamped = { channel: 'email', accountKind: 'agent', relation: 'owner', ownerWords: 'yes', ownerWordsAt: FLOOR + 1000 };
    write('email', stamped, FLOOR + 1000);
    expect(ownerWroteSince(FLOOR)).toBe(true);
    connection.getDb().prepare('DELETE FROM messages').run();
    const { relation: _relation, ...unstamped } = stamped;
    write('email', unstamped, FLOOR + 1000);
    expect(ownerWroteSince(FLOOR)).toBe(false);
  });
  it('his message before the floor, and nothing after, does not count', () => {
    write('dashboard', { channel: 'dashboard', accountKind: 'agent', authorized: true, relation: 'owner' }, FLOOR - 1000);
    expect(ownerWroteSince(FLOOR)).toBe(false);
  });
});
