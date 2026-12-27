// The dashboard's own files travel compressed and the browser keeps them; a missing one is never kept.
// Entry: the real server in production mode, over a dashboard folder made for this test.
import { afterAll, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'kept-files-'));
const dist = path.join(root, 'packages/dashboard/dist');
for (const dir of ['assets', 'fonts']) fs.mkdirSync(path.join(dist, dir), { recursive: true });
fs.writeFileSync(path.join(dist, 'index.html'), '<!doctype html><html lang="en"><body></body></html>');
const SCRIPT = 'const word = 1;\n'.repeat(500);
fs.writeFileSync(path.join(dist, 'assets/index-abc.js'), SCRIPT);
fs.writeFileSync(path.join(dist, 'fonts/a.woff2'), 'font');

const db = new Database(':memory:');
db.exec('CREATE TABLE config (key TEXT PRIMARY KEY, value TEXT, created_at TEXT, updated_at TEXT)');
vi.mock('../../db/connection.js', () => ({ getDb: () => db, closeDb: vi.fn(), getDbPath: () => ':memory:' }));
vi.stubEnv('NODE_ENV', 'production');
const home = process.cwd();
process.chdir(root);
const { createServer } = await import('../server.js');
const { app } = createServer();
const get = (url: string) => app.request(url, { headers: { 'Accept-Encoding': 'gzip' } });

afterAll(() => { vi.unstubAllEnvs(); process.chdir(home); fs.rmSync(root, { recursive: true, force: true }); });

describe('the files of the dashboard', () => {
  it('a script comes compressed, and whole, and is kept for good', async () => {
    const res = await get('/assets/index-abc.js');
    expect(res.headers.get('Content-Encoding')).toBe('gzip');
    expect(res.headers.get('Cache-Control')).toContain('immutable');
    expect(await new Response(res.body!.pipeThrough(new DecompressionStream('gzip'))).text()).toBe(SCRIPT);
  });

  it('a font is kept for a week', async () => {
    expect((await get('/fonts/a.woff2')).headers.get('Cache-Control')).toBe('public, max-age=604800');
  });

  it('a file that is not there is not kept', async () => {
    expect((await get('/assets/index-old.js')).headers.get('Cache-Control') ?? '').not.toContain('max-age');
  });
});
