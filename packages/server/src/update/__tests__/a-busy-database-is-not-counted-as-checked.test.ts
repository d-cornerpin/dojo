// The daily integrity check's wait starts at an answer: the real watchdog, meeting a locked database,
// records no check time, so its next cycle tries again.
import { describe, it, expect, afterAll } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WATCHDOG_SRC = path.resolve(HERE, '../../../../../watchdog/src/index.ts');

const home = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'wd-busy-'));
const dbPath = path.join(home, '.dojo', 'data', 'dojo.db');
fs.mkdirSync(path.dirname(dbPath), { recursive: true });
const holder = new Database(dbPath);
holder.exec('CREATE TABLE t (x); BEGIN EXCLUSIVE');
let child: ChildProcess | null = null;

afterAll(() => {
  child?.kill('SIGKILL');
  holder.close();
  fs.rmSync(home, { recursive: true, force: true });
});

const read = (file: string): string => {
  try { return fs.readFileSync(path.join(home, '.dojo', file), 'utf-8'); } catch { return ''; }
};

describe('the integrity check against a locked database', () => {
  it('is not recorded as done', async () => {
    // Port 9 is closed and the scratch home names no recipient, so nothing is restarted or texted.
    child = spawn(process.execPath, ['--import', 'tsx', WATCHDOG_SRC], {
      env: { ...process.env, HOME: home, DOJO_URL: 'http://127.0.0.1:9' },
      stdio: 'ignore',
    });
    await expect.poll(() => read('logs/watchdog.log'), { timeout: 25_000, interval: 200 }).toContain('Database integrity check error');
    expect((JSON.parse(read('watchdog-state.json')) as { lastIntegrityAt: number | null }).lastIntegrityAt).toBeNull();
  });
});
