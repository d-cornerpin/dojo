// A message that is only a list in code form is words: it is saved, and the model reads it as written.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => {
    if (!mockDb.current) throw new Error('test DB not initialized');
    return mockDb.current;
  },
  getDbPath: () => ':memory:',
}));

import { runMigrations } from '../../db/migrations.js';
import { insertMessage } from '../message-store.js';
import { assembleContext } from '../assembler.js';

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  mockDb.current.exec(`INSERT INTO providers (id, name, type, auth_type) VALUES ('p', 'P', 'anthropic', 'api_key');
    INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, is_enabled) VALUES ('m', 'p', 'M', 'm-1', '["tools"]', 200000, 1);
    INSERT INTO agents (id, name, model_id, status, config, classification) VALUES ('primary', 'Primary', 'm', 'idle', '{}', 'sensei');
    INSERT INTO conversations (id, agent_id, channel, provider, counterparty_id, created_at) VALUES ('conv-dash', 'primary', 'dashboard', NULL, 'owner', datetime('now'));`);
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('a message that is only a list', () => {
  it.each(['[null]', '[1,2,3]'])('%s is saved and reaches the model as written', async (content) => {
    insertMessage({
      id: 'u1', agentId: 'primary', role: 'user', content, turnNumber: 1, channel: 'dashboard', senderId: 'owner',
      conversationId: 'conv-dash', inboundMeta: JSON.stringify({ channel: 'dashboard', relation: 'owner' }),
    });
    const { messages } = await assembleContext('primary', 'm');
    const said = messages.flatMap((m) => (typeof m.content === 'string' ? [m.content] : m.content.map((b) => (b.type === 'text' ? b.text : JSON.stringify(b)))));
    expect(said.join('\n')).toContain(content);
  });
});
