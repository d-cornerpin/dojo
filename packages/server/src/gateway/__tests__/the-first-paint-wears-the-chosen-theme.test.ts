// The served page names the saved theme before any script runs, and a page without a login can ask for it.
// Entry: the real server in production mode, over a dashboard folder made for this test.
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'theme-page-'));
fs.mkdirSync(path.join(root, 'packages/dashboard/dist'), { recursive: true });
fs.writeFileSync(path.join(root, 'packages/dashboard/dist/index.html'), '<!doctype html><html lang="en"><body></body></html>');

const db = new Database(':memory:');
db.exec(`
  CREATE TABLE config (key TEXT PRIMARY KEY, value TEXT, created_at TEXT, updated_at TEXT);
  CREATE TABLE agents (id TEXT PRIMARY KEY, name TEXT, status TEXT);
  CREATE TABLE providers (id TEXT PRIMARY KEY);
  CREATE TABLE models (id TEXT PRIMARY KEY, is_enabled INTEGER);
`);
vi.mock('../../db/connection.js', () => ({ getDb: () => db, closeDb: vi.fn(), getDbPath: () => ':memory:' }));

vi.stubEnv('NODE_ENV', 'production');
vi.spyOn(process, 'cwd').mockReturnValue(root);
const { createServer } = await import('../server.js');
const { setConfigValue } = await import('../../config/config-value.js');
const { app } = createServer();

const page = async (): Promise<string> => (await app.request('/settings')).text();
const status = async (): Promise<string | null> =>
  ((await (await app.request('/api/setup/status')).json()) as { data: { theme: string | null } }).data.theme;

beforeEach(() => { db.exec('DELETE FROM config'); });
afterAll(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); fs.rmSync(root, { recursive: true, force: true }); });

describe('the page the Dojo serves', () => {
  it('wears no theme before a choice', async () => {
    expect(await page()).toContain('<html lang="en">');
    expect(await status()).toBeNull();
  });

  it('wears the chosen one, and says it without a login', async () => {
    setConfigValue('theme', 'daylight');
    expect(await page()).toContain('<html data-theme="daylight" lang="en">');
    expect(await status()).toBe('daylight');
  });

  it('never writes a value that is not a plain id', async () => {
    setConfigValue('theme', '"><script>');
    expect(await page()).toContain('<html lang="en">');
  });
});
