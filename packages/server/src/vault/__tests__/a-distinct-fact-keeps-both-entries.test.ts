// "This is different" keeps BOTH facts: a save the agent marks distinct is never folded into a
// near-identical older entry (owner answer 6), and saving one of the two again leaves the other alone.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('no db'); return mockDb.current; },
  closeDb: vi.fn(), getDbPath: () => ':memory:',
}));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn(), stampPersistedRow: (e: unknown) => e }));
vi.mock('../../logger.js', () => {
  const noop = (): void => {};
  return { createLogger: () => ({ debug: noop, info: noop, warn: noop, error: noop }), setLogBroadcast: noop, readLogEntries: () => [] };
});
// Two near-identical vectors (similarity 0.96), so the >=0.92 supersede path is the one in play.
vi.mock('../../memory/embeddings.js', () => ({
  generateEmbedding: async (text: string) => { const v = new Float32Array(8); v[0] = 1; v[1] = text.includes('red') ? 0.3 : 0; return v; },
  queueEmbedding: () => undefined, storeEmbedding: async () => undefined,
  refreshEmbedding: () => undefined, getEmbeddingStatus: () => ({}),
}));

import { runMigrations } from '../../db/migrations.js';
import { createEntry } from '../store.js';

const db = (): Database.Database => mockDb.current!;
const live = (): number => (db().prepare('SELECT COUNT(*) AS n FROM vault_entries WHERE is_obsolete = 0').get() as { n: number }).n;
const base = { agentId: 'a1', agentName: 'A', type: 'fact', tags: [], isPinned: false, isPermanent: false, source: 'agent' } as const;

beforeEach(() => { mockDb.current = new Database(':memory:'); runMigrations(); });
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('a fact marked distinct keeps both entries', () => {
  it('without distinct, a different-wording near-copy still supersedes (a correction wins)', async () => {
    await createEntry({ ...base, content: 'The spare key is in the blue binder' });
    await createEntry({ ...base, content: 'The spare key is in the red binder' });
    expect(live()).toBe(1);
  });
  it('with distinct, both stay live', async () => {
    await createEntry({ ...base, content: 'The spare key is in the blue binder' });
    await createEntry({ ...base, content: 'The spare key is in the red binder', distinct: true });
    expect(live()).toBe(2);
  });
  it('saving the second of the two again finds itself and hides neither', async () => {
    await createEntry({ ...base, content: 'The spare key is in the blue binder' });
    const second = await createEntry({ ...base, content: 'The spare key is in the red binder', distinct: true });
    expect((await createEntry({ ...base, content: 'The spare key is in the red binder' })).id).toBe(second.id);
    expect(live()).toBe(2);
  });
  it('a correction that cannot be stored leaves the old fact live', async () => {
    await createEntry({ ...base, content: 'The spare key is in the blue binder' });
    db().exec("CREATE TRIGGER full BEFORE INSERT ON vault_entries BEGIN SELECT RAISE(ABORT, 'disk full'); END");
    await expect(createEntry({ ...base, content: 'The spare key is in the red binder' })).rejects.toThrow('disk full');
    expect(live()).toBe(1);
  });
});
