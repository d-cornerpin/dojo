// A picture `file_read` kept by reference (an image block whose source is a path, never base64) reads
// through the stored-row readers as one line: path, media type, pixel size, byte size, no base64.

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
import { findToolResult } from '../kept-results.js';
import { showPointer } from '../kept-row-view.js';

let fresh: Buffer | null = null;
beforeEach(() => {
  if (!fresh) {
    mockDb.current = new Database(':memory:');
    runMigrations();
    fresh = mockDb.current.serialize();
  }
  const db = mockDb.current = new Database(fresh);
  db.exec(`INSERT INTO providers (id, name, type, auth_type) VALUES ('p', 'P', 'anthropic', 'api_key');
    INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, is_enabled) VALUES ('m', 'p', 'M', 'm-1', '["tools"]', 200000, 1);
    INSERT INTO agents (id, name, model_id, status, config, classification) VALUES ('primary', 'Primary', 'm', 'idle', '{}', 'sensei');
    INSERT INTO conversations (id, agent_id, channel, provider, counterparty_id, created_at) VALUES ('conv-dash', 'primary', 'dashboard', NULL, 'owner', datetime('now'));`);
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

const reference = { type: 'path', path: '/photo.png', media_type: 'image/png', width: 640, height: 480, bytes: 12345 };
const picture = { type: 'image', source: reference };
const toolRow = (id: string, blocks: unknown[]): void => insertMessage({
  id, agentId: 'primary', role: 'tool', turnNumber: 1, channel: 'dashboard', senderId: 'owner', conversationId: 'conv-dash',
  content: JSON.stringify(blocks),
});

describe('a kept picture reference reads as one line', () => {
  it('a result read by its tool call id includes the line, with no base64', () => {
    toolRow('r-1', [{ type: 'tool_result', tool_use_id: 'read-1', content: [{ type: 'text', text: 'read: photo.png' }, picture] }]);
    const found = findToolResult('primary', 'read-1');
    expect(found?.content).toContain('/photo.png');
    expect(found?.content).toContain('image/png');
    expect(found?.content).toContain('640x480');
    expect(found?.content).toContain('12,345 bytes');
    expect(found?.content).not.toContain('base64');
  });

  it('a row of only a reference block, read by its msg handle, is the line and not JSON', () => {
    toolRow('r-2', [picture]);
    showPointer('primary', 'r-2');
    const found = findToolResult('primary', 'msg:r-2');
    expect(found?.content).toContain('/photo.png');
    expect(found?.content).toContain('image/png');
    expect(found?.content).toContain('640x480');
    expect(found?.content).toContain('12,345 bytes');
    expect(found?.content).not.toContain('{"type"');
  });
});
