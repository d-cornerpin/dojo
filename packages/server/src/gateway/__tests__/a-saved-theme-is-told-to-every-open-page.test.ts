// A theme saved through the settings route is announced, so other open pages change with it.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';

const db = new Database(':memory:');
db.exec('CREATE TABLE config (key TEXT PRIMARY KEY, value TEXT, created_at TEXT, updated_at TEXT)');
vi.mock('../../db/connection.js', () => ({ getDb: () => db, closeDb: vi.fn(), getDbPath: () => ':memory:' }));
const frames: unknown[] = [];
vi.mock('../ws.js', () => ({ broadcast: (e: unknown) => { frames.push(e); }, stampPersistedRow: (e: unknown) => e }));

const { configRouter } = await import('../routes/config.js');

const save = (key: string, value: string) =>
  configRouter.request(`/settings/${key}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ value }) });

beforeEach(() => { frames.length = 0; });

describe('saving a theme', () => {
  it('tells every open page', async () => {
    expect((await save('theme', 'daylight')).status).toBe(200);
    expect(frames).toEqual([{ type: 'theme:changed', theme: 'daylight' }]);
  });

  it('says nothing for another setting', async () => {
    await save('orb_quality', 'lite');
    expect(frames).toEqual([]);
  });
});
