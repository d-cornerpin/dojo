// A key-shaped value is refused by every way of writing a memory, and nothing is stored; plain edits still work.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({ getDb: () => mockDb.current!, getDbPath: () => ':memory:' }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn(), stampPersistedRow: (e: unknown) => e }));
vi.mock('../../memory/embeddings.js', () => {
  let n = 0;
  return {
    generateEmbedding: async () => { const v = new Float32Array(8); v[n++ % 8] = 1; return v; },
    queueEmbedding: () => undefined, storeEmbedding: async () => undefined, refreshEmbedding: () => undefined,
  };
});
vi.mock('../../config/platform.js', async (orig) => ({
  ...(await orig<typeof import('../../config/platform.js')>()), isPrimaryAgent: (id: string) => id === 'main', getPrimaryAgentId: () => 'main',
}));

import { runMigrations } from '../../db/migrations.js';
import { executeTool, toolResultOf } from '../../agent/tools/index.js';
import { vaultRouter } from '../../gateway/routes/vault.js';
import { createEntry, getEntry } from '../store.js';

const KEY = `The deploy token is ghp_${'a1'.repeat(12)}`;
const REFUSED = /looks like it contains a credential/;
const db = (): Database.Database => mockDb.current!;
const call = async (agentId: string, name: string, args: Record<string, unknown>) =>
  toolResultOf(await executeTool(agentId, { id: `tc-${Math.random()}`, name, arguments: args }));
const entries = (): number => (db().prepare('SELECT COUNT(*) AS c FROM vault_entries').get() as { c: number }).c;
const seed = async (): Promise<string> =>
  (await createEntry({ agentId: 'main', type: 'fact', content: 'The deploy runs from the blue laptop', tags: [], source: 'agent' })).id;

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations(mockDb.current);
  db().prepare("INSERT OR IGNORE INTO agent_groups (id, name, created_by) VALUES ('crew', 'Crew', 'main')").run();
  db().prepare("INSERT INTO agents (id, name, status, config, group_id) VALUES ('main', 'Main', 'idle', '{}', 'crew')").run();
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('a key is refused by every vault write door', () => {
  it('vault_remember refuses it and stores nothing', async () => {
    expect((await call('main', 'vault_remember', { content: KEY, type: 'fact' })).content).toMatch(REFUSED);
    expect(entries()).toBe(0);
  });

  it('vault_update refuses it and keeps the old text, while a plain correction goes through', async () => {
    const id = await seed();
    expect((await call('main', 'vault_update', { entry_id: id, new_content: KEY, reason: 'test' })).content).toMatch(REFUSED);
    expect(getEntry(id)!.content).toBe('The deploy runs from the blue laptop');
    await call('main', 'vault_update', { entry_id: id, new_content: 'The deploy runs from the grey laptop', reason: 'corrected' });
    expect(getEntry(id)!.content).toBe('The deploy runs from the grey laptop');
  });

  it('squad_share refuses it as an error and stores nothing', async () => {
    const r = await call('main', 'squad_share', { content: KEY });
    expect(r.isError).toBe(true);
    expect(r.content).toMatch(REFUSED);
    expect(entries()).toBe(0);
  });

  it('the dashboard edit answers 400 and keeps the old text', async () => {
    const id = await seed();
    const res = await vaultRouter.request(`/entries/${id}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: KEY }) });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toMatch(REFUSED);
    expect(getEntry(id)!.content).toBe('The deploy runs from the blue laptop');
  });
});
