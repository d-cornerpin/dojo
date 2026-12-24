// The dashboard sends a technique file's path percent-encoded per segment; the file routes read and write
// the file that name spells.

import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import Database from 'better-sqlite3';
import jwt from 'jsonwebtoken';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../../db/connection.js', () => ({ getDb: () => mockDb.current, closeDb: () => undefined, getDbPath: () => ':memory:' }));
vi.mock('../../../gateway/ws.js', () => ({ broadcast: vi.fn(), stampPersistedRow: (e: unknown) => e }));
vi.mock('../../../memory/embeddings.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), refreshEmbedding: vi.fn() }));
vi.mock('../../../config/loader.js', async (orig) => ({
  ...(await orig<typeof import('../../../config/loader.js')>()),
  getJwtSecret: () => 'test-secret',
}));

import { runMigrations } from '../../../db/migrations.js';
import { createTechnique } from '../../../techniques/store.js';
import { createServer } from '../../server.js';

const app = createServer().app;
const auth = { authorization: `Bearer ${jwt.sign({ userId: 'owner' }, 'test-secret')}`, 'content-type': 'application/json' };
const NAME = 'notes/R&D #1? 100% @=+,;:$.md';
const url = (id: string) => `/api/techniques/${id}/files/${NAME.split('/').map(encodeURIComponent).join('/')}`;
let id = '';
let dir = '';

beforeAll(() => {
  mockDb.current = new Database(':memory:');
  runMigrations(mockDb.current);
  const t = createTechnique({ name: 'symbols', displayName: 'symbols', description: 'd', instructions: '# T\nx', tags: [] });
  id = t.id;
  dir = t.directoryPath;
});
afterAll(() => { mockDb.current?.close(); });

describe('a technique file with symbols in its name', () => {
  it('is written under that name and read back', async () => {
    expect((await app.request(url(id), { method: 'PUT', headers: auth, body: JSON.stringify({ content: 'kept' }) })).status).toBe(200);
    expect(fs.readFileSync(path.join(dir, NAME), 'utf-8')).toBe('kept');
    const res = await app.request(url(id), { headers: auth });
    expect((await res.json()).data).toEqual({ path: NAME, content: 'kept' });
  });

  it('of a technique whose id is "files" is the one named after the route', async () => {
    const t = createTechnique({ name: 'files', displayName: 'Files', description: 'd', instructions: '# T\nx', tags: [] });
    const route = `/api/techniques/${t.id}/files/notes.md`;
    expect(t.id).toBe('files');
    expect((await app.request(route, { method: 'PUT', headers: auth, body: JSON.stringify({ content: 'kept' }) })).status).toBe(200);
    expect(fs.readFileSync(path.join(t.directoryPath, 'notes.md'), 'utf-8')).toBe('kept');
    expect((await (await app.request(route, { headers: auth })).json()).data).toEqual({ path: 'notes.md', content: 'kept' });
  });
});
