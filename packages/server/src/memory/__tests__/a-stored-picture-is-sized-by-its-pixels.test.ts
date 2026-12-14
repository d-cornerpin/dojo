// A stored row is sized by its `token_count`, or by the text fallback when the count is missing. Both counted
// the row's JSON text, so a picture inside a `tool_result` billed its base64 length: a 600 KB photo claimed
// hundreds of thousands of tokens and every group holding one went over budget.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import crypto from 'node:crypto';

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
import { getRecentMessages } from '../store.js';
import { groupTail } from '../tail-horizon.js';
import { estimateImageTokens, estimateTokens, storedRowCost, IMAGE_TOKEN_CEILING } from '../budget.js';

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

// `imagePixelDimensions` reads only the magic bytes and the IHDR dimensions at offsets 16 and 20; the rest
// of the buffer is entropy we control, so the byte size cannot move the expected cost.
function fakePng(w: number, h: number, kiloBytes: number): Buffer {
  const header = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(header, 0);
  header.writeUInt32BE(13, 8);
  header.write('IHDR', 12, 'ascii');
  header.writeUInt32BE(w, 16);
  header.writeUInt32BE(h, 20);
  return Buffer.concat([header, crypto.randomBytes(kiloBytes * 1024)]);
}

type Block = Record<string, unknown>;
const imageBlock = (buf: Buffer): Block => ({
  type: 'image',
  source: { type: 'base64', media_type: 'image/png', data: buf.toString('base64') },
});

let n = 0;
function row(role: 'assistant' | 'tool', content: Block[]): void {
  insertMessage({
    id: `r-${++n}`, agentId: 'primary', role, turnNumber: 1, channel: 'dashboard', senderId: 'owner',
    conversationId: 'conv-dash', content: JSON.stringify(content),
  });
}

describe('a stored picture is sized by its pixels', () => {
  it('costs the call-and-answer group holding a picture by its pixels, and an image-free row exactly as before', () => {
    n = 0;
    row('assistant', [{ type: 'tool_use', id: 'tu_1', name: 'file_read', input: { path: '/photo.png' } }]);
    row('tool', [{ type: 'tool_result', tool_use_id: 'tu_1', content: [
      { type: 'text', text: 'read: photo.png' },
      imageBlock(fakePng(1024, 1024, 600)),
    ] }]);
    row('tool', [{ type: 'tool_result', tool_use_id: 'tu_2', content: [{ type: 'text', text: 'plain output' }] }]);

    const rows = getRecentMessages('primary', 10);
    const group = groupTail(rows).find((g) => g.messages.length === 2);
    expect(group, 'the call and its answer form one group').toBeDefined();
    // ~800K base64 chars as text would claim ~200,000 tokens; the pixels say 1,477 plus the envelope.
    expect(group!.tokens).toBeLessThan(20_000);

    const picture = rows.find((m) => m.content.includes('tu_1') && m.role === 'tool')!;
    // A row whose count was cleared is sized the same way as one that still carries it.
    expect(storedRowCost({ ...picture, tokenCount: null })).toBe(storedRowCost(picture));

    const plain = rows.find((m) => m.content.includes('tu_2'))!;
    expect(plain.tokenCount).toBe(estimateTokens(plain.content));
  });

  it('a stored reference with its pixels costs its pixels, not the ceiling', () => {
    n = 0;
    row('assistant', [{ type: 'tool_use', id: 'tu_1', name: 'file_read', input: { path: '/photo.png' } }]);
    row('tool', [{ type: 'tool_result', tool_use_id: 'tu_1', content: [
      { type: 'text', text: 'read: photo.png' },
      { type: 'image', source: { type: 'path', path: '/photo.png', media_type: 'image/png', width: 1000, height: 1000, bytes: 1234 } },
    ] }]);

    const picture = getRecentMessages('primary', 10).find((m) => m.content.includes('tu_1') && m.role === 'tool')!;
    const cost = storedRowCost({ ...picture, tokenCount: null });
    expect(cost).toBeLessThan(IMAGE_TOKEN_CEILING);
    expect(cost).toBeGreaterThanOrEqual(estimateImageTokens(1000, 1000));
  });
});
