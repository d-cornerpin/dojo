// Whether first run is open is read from what is stored: the finished flag and the password. A restart between
// the password step and the last step loses nothing, and a finished or password-protected box stays shut to
// callers without a login. Entry: the real login, setup status and setup complete routes behind the real auth.

import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Hono } from 'hono';

const fixtureHome = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'setup-restart-home-'));
const SECRETS = path.join(fixtureHome, '.dojo', 'secrets.yaml');
process.env.DOJO_HOME = fixtureHome;

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => mockDb.current!, closeDb: vi.fn(), getDbPath: () => ':memory:',
}));
vi.mock('../../logger.js', () => ({
  createLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }),
  setLogBroadcast: () => {}, readLogEntries: () => [],
}));
vi.mock('../ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../services/after-setup.js', () => ({ startAfterSetup: async () => {} }));
vi.mock('../../agent/groups.js', () => ({ ensureSystemGroup: () => {} }));
vi.mock('../../vault/first-run-profile.js', () => ({ runFirstRunProfileBootstrap: async () => {} }));

/** A server process started now, over whatever is on disk. */
async function boot(): Promise<Hono> {
  vi.resetModules();
  const { authMiddleware } = await import('../middleware/auth.js');
  const { authRouter } = await import('../routes/auth.js');
  const { setupRouter } = await import('../routes/setup.js');
  const app = new Hono();
  app.use('/api/*', authMiddleware);
  app.route('/api/auth', authRouter);
  app.route('/api/setup', setupRouter);
  return app;
}

async function setPassword(app: Hono): Promise<string> {
  const res = await app.request('/api/auth/login', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: 'example-password' }),
  });
  return ((await res.json()) as { data: { token: string } }).data.token;
}

const complete = async (app: Hono, token?: string): Promise<number> =>
  (await app.request('/api/setup/complete', { method: 'POST', headers: token ? { Authorization: `Bearer ${token}` } : {} })).status;

const isFirstRun = async (app: Hono): Promise<boolean> =>
  ((await (await app.request('/api/setup/status')).json()) as { data: { isFirstRun: boolean } }).data.isFirstRun;

beforeEach(() => {
  fs.rmSync(SECRETS, { force: true });
  mockDb.current = new Database(':memory:');
  mockDb.current.exec(`
    CREATE TABLE config (key TEXT PRIMARY KEY, value TEXT, created_at TEXT, updated_at TEXT);
    CREATE TABLE agents (id TEXT PRIMARY KEY, name TEXT, status TEXT);
    CREATE TABLE providers (id TEXT PRIMARY KEY);
    CREATE TABLE models (id TEXT PRIMARY KEY, is_enabled INTEGER);
    INSERT INTO agents (id) VALUES ('primary');
    INSERT INTO providers (id) VALUES ('example-provider');
  `);
});
afterAll(() => { fs.rmSync(fixtureHome, { recursive: true, force: true }); });

describe('setup interrupted after the password step', () => {
  it('is still first run after a restart, and the signed-in owner can finish it', async () => {
    const token = await setPassword(await boot());
    const restarted = await boot();
    expect(await isFirstRun(restarted)).toBe(true);
    expect(await complete(restarted, token)).toBe(200);
    expect(await isFirstRun(restarted)).toBe(false);
  });

  it('takes a login, restarted or not', async () => {
    const app = await boot();
    expect(await isFirstRun(app)).toBe(true); // asked before there was a password
    await setPassword(app);
    expect(await complete(app)).toBe(401);
    expect(await complete(await boot())).toBe(401);
  });
});

describe('a finished box', () => {
  it('stays shut: no setup without a login, and no second completion with one', async () => {
    const app = await boot();
    const token = await setPassword(app);
    await complete(app, token);
    const restarted = await boot();
    expect(await complete(restarted)).toBe(401);
    expect(await complete(restarted, token)).toBe(403);
    expect(await isFirstRun(restarted)).toBe(false);
  });
});
