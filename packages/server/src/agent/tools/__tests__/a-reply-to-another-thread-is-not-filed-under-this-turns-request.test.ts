// gmail_reply names no recipient: the thread and addressee it turns out to have decide the conversation the send is
// filed under, so answering another mail never counts as the answer to this turn's request. A reply to the request's own
// mail stays with the request, though its Reply-To names another address.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../../google/auth.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), getValidAccessTokenForAccount: async () => 'token' }));

const MAIN = 'agent-main';
const SENDER = 'requester@example.com';
const home = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'reply-thread-'));
vi.stubEnv('DOJO_HOME', home);

const connection = await import('../../../db/connection.js');
const migrations = await import('../../../db/migrations.js');
const platform = await import('../../../config/platform.js');
const { executeTool, toolResultOf } = await import('../index.js');
const { openTurnContext, endTurnContext } = await import('../../turn-context.js');
const { resolveOrCreateConversation } = await import('../../../memory/conversations.js');

const thread = (root: string): string => resolveOrCreateConversation(MAIN, { channel: 'email', provider: 'gmail', counterpartyId: SENDER, threadRoot: root })!;
const json = (data: unknown): Response => new Response(JSON.stringify(data), { status: 200, headers: { 'Content-Type': 'application/json' } });

beforeAll(() => {
  migrations.runMigrations();
  const db = connection.getDb();
  db.prepare("INSERT INTO agents (id, name, status, config, classification, permissions) VALUES (?, 'main', 'idle', '{}', 'sensei', NULL)").run(MAIN);
  db.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('primary_agent_id', ?)").run(MAIN);
  db.prepare("INSERT INTO google_accounts (id, kind, position, email, enabled, connected, send_email) VALUES ('g1', 'agent', 1, 'agent@example.com', 1, 1, 1)").run();
  platform.clearPlatformConfigCache();
  // The message's own id says which thread it is in.
  vi.stubGlobal('fetch', async (url: string, init?: { method?: string }) => {
    if (init?.method === 'POST') return json({ id: `sent-${Math.random()}` });
    const id = /messages\/([^/?]+)/.exec(String(url))?.[1] ?? '';
    const replyTo = id === 'mail-asked' ? [{ name: 'Reply-To', value: 'desk@example.com' }] : [];
    return json({ threadId: id.replace('mail-', 't-'), payload: { headers: [...replyTo, { name: 'From', value: `A Person <${SENDER}>` }, { name: 'Subject', value: 'hi' }, { name: 'Message-ID', value: `<${id}@example.com>` }] } });
  });
});

afterAll(() => {
  endTurnContext(MAIN);
  connection.closeDb();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

describe('a reply to another thread is not filed under this turn\'s request', () => {
  it('the reply on the request\'s thread is filed there, a reply to a second mail under its own', async () => {
    const asked = thread('t-asked');
    connection.getDb().prepare("INSERT INTO messages (id, agent_id, role, content, conversation_id, external_message_id) VALUES ('m1', ?, 'user', 'please', ?, 'mail-asked')").run(MAIN, asked);
    openTurnContext(MAIN).root = { kind: 'ask', id: 'ask-1', sourceMessageId: null, conversationId: asked };
    const reply = async (messageId: string): Promise<string> => {
      const r = toolResultOf(await executeTool(MAIN, { id: `call-${messageId}`, name: 'gmail_reply', arguments: { message_id: messageId, body: 'done' } }));
      expect(r.content).toContain('Reply sent');
      return connection.getDb().prepare("SELECT conversation_id FROM deliveries WHERE tool = 'gmail_reply' ORDER BY rowid DESC LIMIT 1").pluck().get() as string;
    };

    expect(await reply('mail-other')).toBe(thread('t-other'));
    expect(await reply('mail-asked')).toBe(asked);
  });
});
