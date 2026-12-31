// What the Security tab's sign-in card asks (is a sign-in saved, is screen sharing on) is answered from the
// Dojo's own records: no connection to the Mac's screen-sharing port is opened.
import { expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({ getDb: () => mockDb.current, getDbPath: () => ':memory:' }));

import net from 'node:net';
import { setConfigValue } from '../../config/config-value.js';
import { runMigrations } from '../../db/migrations.js';
import { screenShareRouter } from '../../gateway/routes/screen-share.js';

it('says whether a sign-in is saved and screen sharing is on, asking the Mac nothing', async () => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  setConfigValue('screen_share_enabled', 'true');
  const knocks = vi.spyOn(net.Socket.prototype, 'connect');
  const ask = async () => (await screenShareRouter.request('/mac-account')).json();
  expect(await ask()).toEqual({ ok: true, data: { enabled: true, macSignIn: 'none' } });
  await screenShareRouter.request('/mac-account', { method: 'POST', body: JSON.stringify({ username: 'casey-example', password: 'Right-Horse-7' }) });
  expect(await ask()).toEqual({ ok: true, data: { enabled: true, macSignIn: 'saved' } });
  expect(knocks).not.toHaveBeenCalled();
});
