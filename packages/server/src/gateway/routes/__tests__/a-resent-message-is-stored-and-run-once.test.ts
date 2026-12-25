// A send the dashboard repeats under the same id is answered with the stored message: one row, one wake.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  closeDb: vi.fn(),
  getDbPath: () => ':memory:',
}));
vi.mock('../../../gateway/ws.js', () => ({ broadcast: vi.fn(), stampPersistedRow: (e: unknown) => e }));
const handleMessage = vi.hoisted(() => vi.fn(async () => 'queued'));
vi.mock('../../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage }) }));
vi.mock('../../../memory/embeddings.js', () => ({ generateEmbedding: async () => new Float32Array(8), queueEmbedding: () => {} }));

import { runMigrations } from '../../../db/migrations.js';
import { chatRouter } from '../chat.js';

const ID = '0a1b2c3d-0a1b-0a1b-0a1b-0a1b2c3d4e5f';
const send = (agentId: string) => chatRouter.request(`/${agentId}/messages`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: ID, content: 'hello' }),
});

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations(mockDb.current);
  for (const id of ['main', 'other']) {
    mockDb.current.prepare("INSERT INTO agents (id, name, status, config) VALUES (?, ?, 'idle', '{}')").run(id, id);
  }
  handleMessage.mockClear();
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('a resent message', () => {
  it('is stored and run once, and both answers name it', async () => {
    const answers = [await (await send('main')).json(), await (await send('main')).json()];
    expect(answers).toEqual([{ ok: true, data: { messageId: ID } }, { ok: true, data: { messageId: ID } }]);
    expect(mockDb.current!.prepare('SELECT COUNT(*) AS n FROM messages WHERE id = ?').get(ID)).toEqual({ n: 1 });
    expect(handleMessage).toHaveBeenCalledTimes(1);
  });

  it('under an id another agent\'s message holds is refused', async () => {
    await send('main');
    expect((await send('other')).status).toBe(400);
  });
});
