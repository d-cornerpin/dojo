// A save that hides a near-identical memory gives back the hidden words, and how to keep both.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../db/connection.js', () => ({ getDb: () => mockDb.current!, closeDb: vi.fn(), getDbPath: () => ':memory:' }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn(), stampPersistedRow: (e: unknown) => e }));
vi.mock('../../work/obligation-memory.js', async (orig) => ({ ...(await orig<object>()), isObligationNote: async () => false }));
vi.mock('../../memory/embeddings.js', () => ({
  generateEmbedding: async (text: string) => { const v = new Float32Array(8); v[0] = 1; v[1] = text.includes('Tuesday') ? 0.3 : 0; return v; },
  isEmbeddingBackendUnavailable: () => false, warnEmbeddingBackendAbsentOnce: () => undefined,
}));

import { runMigrations } from '../../db/migrations.js';
import { listEntries } from '../store.js';
import { executeVaultRemember } from '../tools.js';

const save = (content: string, distinct?: boolean) => executeVaultRemember('a1', { content, type: 'fact', distinct });
const live = () => listEntries({ agentId: 'a1' }).map((e) => e.content).sort();

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  mockDb.current.prepare("INSERT INTO agents (id, name, status) VALUES ('a1', 'Desk', 'idle')").run();
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('a save that replaces another memory', () => {
  it('names the hidden words, and saving those as distinct leaves both', async () => {
    expect(await save('[2026-12-01] Child one sees the dentist on Monday')).not.toContain('replaced');
    const out = await save('[2026-12-02] Child two sees the dentist on Tuesday');
    expect(live()).toEqual(['[2026-12-02] Child two sees the dentist on Tuesday']);
    const hidden = /now hidden: "(.+?)"/.exec(out)?.[1];
    expect(hidden).toBe('[2026-12-01] Child one sees the dentist on Monday');
    expect(await save(hidden!, true)).not.toContain('replaced');
    expect(live()).toHaveLength(2);
  });
});
