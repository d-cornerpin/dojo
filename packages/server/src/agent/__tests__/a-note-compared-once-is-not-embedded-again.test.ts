// The repeat check for notes between agents remembers what it has compared: a later note on the thread
// waits for the embedding of its own words only, and a repeated note is still held back.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
const embedded: string[] = [];
vi.mock('../../db/connection.js', () => ({ getDb: () => mockDb.current!, getDbPath: () => ':memory:' }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn(), stampPersistedRow: (e: unknown) => e }));
vi.mock('../runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => {}, isRunning: () => false }), stopAgent: () => {} }));
// Each subject has its own direction, so only two notes about one subject look alike.
const SUBJECTS = ['car', 'tent', 'food'];
vi.mock('../../memory/embeddings.js', () => ({
  generateEmbedding: async (text: string) => {
    embedded.push(text);
    return Float32Array.from(SUBJECTS, (s) => (text.includes(s) ? 1 : 0));
  },
  queueEmbedding: () => {},
}));

import { runMigrations } from '../../db/migrations.js';
import { executeTool, toolResultOf } from '../tools/index.js';

const send = async (payload: string, thread?: string) => toolResultOf(await executeTool('main', {
  id: `tc-${Math.random()}`, name: 'send_to_agent',
  arguments: { agent: 'packer', intent: 'FYI', payload, ...(thread ? { thread_id: thread } : {}) },
}));

beforeEach(() => {
  embedded.length = 0;
  mockDb.current = new Database(':memory:');
  runMigrations();
  mockDb.current.prepare("INSERT INTO agents (id, name, status, config) VALUES ('main', 'Main', 'idle', '{}'), ('packer', 'Packer', 'idle', '{}')").run();
});

describe('a note compared once is not embedded again', () => {
  it('a third note on a thread asks for its own embedding only, and a repeat is still held back', async () => {
    await send('The car leaves at nine.');
    const thread = (mockDb.current!.prepare("SELECT a2a_thread_id AS t FROM messages WHERE agent_id = 'packer'").get() as { t: string }).t;
    await send('The tent is in the loft.', thread);

    embedded.length = 0;
    await send('The food is in the cool box.', thread);
    expect(embedded).toEqual(['The food is in the cool box.']);

    embedded.length = 0;
    const again = await send('The car goes at nine.', thread);
    expect(again.content).toContain('too similar');
    expect(embedded).toEqual(['The car goes at nine.']);
  });
});
