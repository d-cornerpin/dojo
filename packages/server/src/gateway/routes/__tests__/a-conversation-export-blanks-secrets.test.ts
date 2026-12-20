// Exporting one conversation gives the owner a plain text file: one line per message, said who and
// when, secrets blanked, and nothing in the file that is not the owner's own traffic.

import { it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../../db/connection.js', async () => {
  const os = await import('node:os');
  const p = await import('node:path');
  return {
    getDb: () => {
      if (!mockDb.current) throw new Error('test DB not initialized');
      return mockDb.current;
    },
    closeDb: vi.fn(),
    getDbPath: () => p.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-conversation-export', 'dojo.db'),
  };
});
// The export is a read; the broadcaster is stubbed so the module loads without a socket.
vi.mock('../../ws.js', () => ({
  broadcast: () => {},
  stampPersistedRow: (e: unknown) => e,
}));

import { runMigrations } from '../../../db/migrations.js';
import { chatRouter } from '../chat.js';
import { fenceExternal } from '../../../tools/external-content.js';

const AGENT = 'ag-helper';
const KEY = `sk-ant-${'abcdefghijklmnopqrstuvwxyz'.slice(0, 26)}abcd`;

beforeEach(() => {
  mockDb.current?.close();
  mockDb.current = new Database(':memory:');
  runMigrations(mockDb.current);
  const db = mockDb.current;
  db.prepare(`INSERT INTO agents (id, name, status) VALUES (?, 'Helper Bot', 'idle')`).run(AGENT);
  const row = db.prepare(`
    INSERT INTO messages (id, agent_id, role, content, created_at, lane, display_kind, source_agent_id, turn_number)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const at = Date.UTC(2026, 10, 11, 9, 30);
  row.run('m1', AGENT, 'user', `my key is ${KEY}`, at, 'owner', 'user-text', null, 1);
  row.run('m2', AGENT, 'assistant', 'Thanks, noted.', at + 1000, 'owner', 'agent-text', null, 1);
  row.run('m3', AGENT, 'assistant', 'a tool call', at + 2000, 'owner', 'tool-turn', null, 1);
  row.run('m4', AGENT, 'assistant', 'an engine note', at + 3000, 'owner', 'engine-note', null, 1);
  row.run('m6', AGENT, 'user', '[SOURCE: IMESSAGE FROM Example Contact]\nsee you at noon', at + 5000, 'owner', 'user-text', null, 2);
  row.run('m5', AGENT, 'user', `other agent said ${KEY}`, at + 4000, 'a2a', 'user-text', 'ag-other', 1);
  row.run('m7', AGENT, 'user', 'look at this\n\n[Image attached: cat.png (10 bytes), fileId: f-1]\nPath: /tmp/example/1_cat.png\nIf your model supports vision, look at it.', at + 6000, 'owner', 'user-text', null, 3);
});
afterEach(() => { vi.restoreAllMocks(); mockDb.current?.close(); mockDb.current = null; });

it('exports the owner conversation as plain text with the key blanked', async () => {
  const res = await chatRouter.request(`/${AGENT}/export.txt`);
  expect(res.status).toBe(200);
  expect(res.headers.get('content-type') ?? '').toMatch(/^text\/plain\b/);
  expect(res.headers.get('content-disposition') ?? '').toContain('Helper-Bot-conversation-');

  const body = await res.text();
  const lines = body.split('\n');
  expect(lines).toHaveLength(4);
  expect(lines[0]).toMatch(/^\[\d{4}-\d{2}-\d{2} \d{2}:\d{2}\] You: my key is /);
  expect(lines[1]).toMatch(/^\[\d{4}-\d{2}-\d{2} \d{2}:\d{2}\] Helper Bot: Thanks, noted\.$/);
  expect(body).not.toContain(KEY);
  expect(body).toContain('<redacted-credential>');
  expect(body).not.toContain('a tool call');
  expect(body).not.toContain('an engine note');
  expect(lines[2]).toMatch(/^\[\d{4}-\d{2}-\d{2} \d{2}:\d{2}\] Example Contact: see you at noon$/);
  expect(body).not.toContain('You: see you');
  expect(body).not.toContain('other agent said');
  expect(lines[3]).toMatch(/You: look at this$/);
  expect(body).not.toContain('attached:');
  expect(body).not.toContain('/tmp/example');
});

it('refuses to export a conversation the owner does not have', async () => {
  const res = await chatRouter.request('/no-such-agent/export.txt');
  expect(res.status).toBe(404);
  expect(await res.json()).toEqual({ ok: false, error: 'Agent not found' });
});

it('shows a contact\'s words without the fence the model reads', async () => {
  mockDb.current!.prepare(`
    INSERT INTO messages (id, agent_id, role, content, created_at, lane, display_kind, source_agent_id, turn_number)
    VALUES ('m8', ?, 'user', ?, ?, 'owner', 'user-text', NULL, 4)
  `).run(AGENT, fenceExternal('text message', 'Example Contact', 'see you at noon'), Date.UTC(2026, 10, 11, 9, 40));
  const body = await (await chatRouter.request(`/${AGENT}/export.txt`)).text();
  expect(body.split('\n').at(-1)).toMatch(/: see you at noon$/);
  expect(body).not.toContain('EXTERNAL');
});
