// The main agent saving a changed fact is told of the one the night saved, which it recalls and may change.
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
// Two wordings of one fact: MOVED is 0.85 similar to the first one.
vi.mock('../../memory/embeddings.js', () => ({
  generateEmbedding: async (text: string) => new Float32Array(text.includes('MOVED') ? [0.85, 0.52678] : [1, 0]),
  isEmbeddingBackendUnavailable: () => false,
  warnEmbeddingBackendAbsentOnce: () => {},
  queueEmbedding: () => {},
}));

import { runMigrations } from '../../db/migrations.js';
import { createEntry } from '../store.js';
import { executeVaultRemember } from '../tools.js';

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations(mockDb.current);
  for (const id of ['primary', 'dreamer']) {
    mockDb.current.prepare("INSERT INTO agents (id, name, status, config) VALUES (?, ?, 'idle', '{}')").run(id, id);
  }
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('a correction in chat is told of the memory the night saved', () => {
  it('names the old one and saves nothing beside it', async () => {
    const night = await createEntry({ agentId: 'dreamer', type: 'fact', content: 'Dentist: Tuesday 15:00.' });
    const answer = await executeVaultRemember('primary', { content: 'Dentist MOVED: Thursday 15:00.', type: 'fact' });
    expect(answer).toMatch(/^Near-duplicate:/);
    expect(answer).toContain(`vault_update(entry_id="${night.id}"`);
    expect(mockDb.current!.prepare('SELECT COUNT(*) FROM vault_entries').pluck().get()).toBe(1);
  });
});
