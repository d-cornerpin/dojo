// Restoring an earlier version of a technique makes its text current as a new version; nothing is lost.

import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({ getDb: () => mockDb.current, closeDb: () => undefined, getDbPath: () => ':memory:' }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn(), stampPersistedRow: (e: unknown) => e }));
vi.mock('../../memory/embeddings.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), refreshEmbedding: vi.fn() }));

import { runMigrations } from '../../db/migrations.js';
import { createTechnique, deleteTechnique, getTechnique, updateTechniqueInstructions } from '../store.js';
import { getVersions, versionFilePath } from '../versioning.js';
import { techniquesRouter } from '../../gateway/routes/techniques.js';

let id = '';

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations(mockDb.current);
  id = createTechnique({ name: 'restorable', displayName: 'Restorable', description: 'd', instructions: '# T\nfirst', tags: [] }).id;
  updateTechniqueInstructions(id, '# T\nsecond', 'second', 'dashboard', { validateReferences: false });
  updateTechniqueInstructions(id, '# T\nthird', 'third', 'dashboard', { validateReferences: false });
});
afterEach(() => { deleteTechnique(id); mockDb.current?.close(); });

const restore = (n: number) => techniquesRouter.request(`/${id}/versions/${n}/restore`, { method: 'POST' });

describe('restoring a version makes it current as a new version', () => {
  it('version 1 becomes version 4 with its text and a summary that says so', async () => {
    expect(getTechnique(id)!.version).toBe(3);
    const body = await (await restore(1)).json() as { ok: boolean };
    expect(body.ok).toBe(true);
    expect(getTechnique(id)!.version).toBe(4);
    const latest = getVersions(id)[0];
    expect(latest.versionNumber).toBe(4);
    expect(latest.techniqueMd).toBe(getVersions(id).find(v => v.versionNumber === 1)!.techniqueMd);
    expect(latest.changeSummary).toBe('Restored version 1');
    expect(fs.existsSync(versionFilePath(getTechnique(id)!.directoryPath, 4))).toBe(true);
    expect(fs.readFileSync(path.join(getTechnique(id)!.directoryPath, 'TECHNIQUE.md'), 'utf-8')).toContain('first');
  });

  it('a version that does not exist answers 404', async () => {
    const res = await restore(9);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ ok: false, error: 'Version not found' });
  });
});
