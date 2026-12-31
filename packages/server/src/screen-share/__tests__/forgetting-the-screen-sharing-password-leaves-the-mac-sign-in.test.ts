// The status says whether a screen-sharing password is kept and never what it is; forgetting it leaves the Mac's sign-in saved.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({ getDb: () => mockDb.current, getDbPath: () => ':memory:' }));

import { runMigrations } from '../../db/migrations.js';
import { screenShareRouter } from '../../gateway/routes/screen-share.js';

beforeEach(() => { mockDb.current = new Database(':memory:'); runMigrations(); });
afterEach(() => { mockDb.current?.close(); });

const send = (route: string, method: string, body?: object) => screenShareRouter.request(route, { method, body: JSON.stringify(body) });
const read = async (route: string) => (await screenShareRouter.request(route)).text();

it('is said to be kept, never shown, and goes alone', async () => {
  expect(JSON.parse(await read('/status')).data.vncPasswordKept).toBe(false);
  await send('/vnc-password', 'POST', { password: 'Old-View-4' });
  await send('/mac-account', 'POST', { username: 'casey-example', password: 'Right-Horse-7' });
  const kept = await read('/status');
  expect(JSON.parse(kept).data.vncPasswordKept).toBe(true);
  expect(kept).not.toMatch(/Old-View-4|Right-Horse-7/);
  await send('/vnc-password', 'DELETE');
  expect(JSON.parse(await read('/status')).data.vncPasswordKept).toBe(false);
  expect(JSON.parse(await read('/mac-account')).data.macSignIn).toBe('saved');
});
