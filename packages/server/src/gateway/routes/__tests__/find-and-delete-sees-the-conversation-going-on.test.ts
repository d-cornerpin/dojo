// Find and delete reaches what was said in the conversation going on, before anything has copied it for the Dreamer.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  getDbPath: () => ':memory:',
}));
vi.mock('../../../memory/embeddings.js', () => ({ generateEmbedding: async () => new Float32Array([1, 0]), isEmbeddingBackendUnavailable: () => false, warnEmbeddingBackendAbsentOnce: () => {}, queueEmbedding: () => {} }));
vi.mock('../../ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { runMigrations } from '../../../db/migrations.js';
import { insertMessage } from '../../../memory/message-store.js';
import { archiveAgentConversation } from '../../../vault/archive.js';
import { memoryRouter } from '../memory.js';

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations(mockDb.current);
  for (const id of ['primary', 'dreamer']) {
    mockDb.current.prepare("INSERT INTO agents (id, name, status, config) VALUES (?, ?, 'idle', '{}')").run(id, id);
  }
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

interface Hits { data: { hits: Array<{ kind: string; id: string; agentId: string }> } }
const search = async (q: string) => ((await (await memoryRouter.request(`/forensic-search?q=${encodeURIComponent(q)}`)).json()) as Hits).data.hits.filter((h) => h.kind === 'archive');
const copies = () => mockDb.current!.prepare('SELECT agent_id FROM vault_conversations ORDER BY agent_id').pluck().all();

describe('find and delete sees the conversation going on', () => {
  it('lists the words, and the purged copy does not come back at the next new session', async () => {
    insertMessage({ agentId: 'primary', role: 'user', content: 'Good morning.' });
    archiveAgentConversation('primary', true);
    insertMessage({ agentId: 'primary', role: 'assistant', content: 'The gate code is 4471.' });
    insertMessage({ agentId: 'dreamer', role: 'user', content: 'Nothing of that here.' });

    const hits = await search('gate code is 4471');
    expect(hits).toHaveLength(1);
    expect(hits[0].agentId).toBe('primary');
    expect(copies()).toEqual(['primary', 'primary']);

    await memoryRouter.request('/forensic-purge', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ q: 'gate code', items: [{ kind: 'archive', id: hits[0].id }] }) });
    archiveAgentConversation('primary', true);
    expect(await search('gate code is 4471')).toHaveLength(0);
  });
});
