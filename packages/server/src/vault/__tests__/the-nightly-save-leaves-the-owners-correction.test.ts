// The Dreamer reads old conversations: an old value it saves again does not hide the owner's corrected words.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  getDbPath: () => ':memory:',
}));
vi.mock('../../config/platform.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  getPrimaryAgentId: () => 'primary', getDreamerAgentId: () => 'dreamer',
  isPrimaryAgent: (id: string) => id === 'primary', isDreamerAgent: (id: string) => id === 'dreamer',
  getHouseholdAgentIds: () => ['primary', 'dreamer'],
}));
// Two wordings of one fact: MOVED is 0.97 similar to the first one.
vi.mock('../../memory/embeddings.js', () => ({
  generateEmbedding: async (text: string) => new Float32Array(text.includes('MOVED') ? [0.97, 0.2431] : [1, 0]),
  isEmbeddingBackendUnavailable: () => false,
  warnEmbeddingBackendAbsentOnce: () => {},
  queueEmbedding: () => {},
}));

import { runMigrations } from '../../db/migrations.js';
import { createEntry, getEntry, updateEntry } from '../store.js';

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations(mockDb.current);
  for (const id of ['primary', 'dreamer']) {
    mockDb.current.prepare("INSERT INTO agents (id, name, status, config) VALUES (?, ?, 'idle', '{}')").run(id, id);
  }
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('the nightly save leaves the owner\'s correction', () => {
  it('keeps the corrected memory beside what the Dreamer saves', async () => {
    const saved = await createEntry({ agentId: 'dreamer', type: 'fact', content: 'The dentist is on Thursday.', source: 'dreamer' });
    updateEntry(saved.id, { source: 'owner' });
    await createEntry({ agentId: 'dreamer', type: 'fact', content: 'The dentist MOVED to Tuesday.', source: 'dreamer' });
    expect(getEntry(saved.id)!.isObsolete).toBe(false);
  });
});
