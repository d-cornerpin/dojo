// The page shows a sensei's rank as locked: a request sent straight to the server cannot change it either.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../../db/connection.js', () => ({ getDb: () => mockDb.current!, closeDb: vi.fn(), getDbPath: () => ':memory:' }));
vi.mock('../../ws.js', () => ({ broadcast: vi.fn(), stampPersistedRow: (e: unknown) => e }));

import { runMigrations } from '../../../db/migrations.js';
import { agentsRouter } from '../agents.js';

const seed = (id: string, rank: string): void => {
  mockDb.current!.prepare(`
    INSERT INTO agents (id, name, status, config, spawn_depth, created_by, classification, created_at, updated_at)
    VALUES (?, ?, 'idle', '{}', 0, 'owner', ?, datetime('now'), datetime('now'))
  `).run(id, id, rank);
};
const row = (id: string) => mockDb.current!.prepare('SELECT name, classification FROM agents WHERE id = ?').get(id) as { name: string; classification: string };
const put = (id: string, body: unknown) => agentsRouter.request(`/${id}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('PUT /agents/:id and rank', () => {
  it.each(['ronin', 'apprentice'])('refuses to make a sensei %s, and writes nothing else of the request', async (rank) => {
    seed('a1', 'sensei');
    const res = await put('a1', { classification: rank, name: 'New Name' });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ ok: false, error: expect.stringContaining('one the Dojo runs on') });
    expect(row('a1')).toEqual({ name: 'a1', classification: 'sensei' });
  });

  it('still edits the rest of a sensei, and still changes another agent\'s rank', async () => {
    seed('a1', 'sensei');
    seed('a2', 'apprentice');
    expect((await put('a1', { name: 'New Name', classification: 'sensei' })).status).toBe(200);
    expect(row('a1')).toEqual({ name: 'New Name', classification: 'sensei' });
    expect((await put('a2', { classification: 'ronin' })).status).toBe(200);
    expect(row('a2').classification).toBe('ronin');
  });
});
