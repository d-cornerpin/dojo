// A launchd output file over 5 MB is cut in place to its newest 512 KB at a watchdog check, so its last
// line survives; a small one is left alone. Runs the real watchdog source against a scratch HOME
// (port 9 is closed and there is no recipient, so nothing is restarted or texted).
import { describe, it, expect, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const WATCHDOG_SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../../watchdog/src/index.ts');
const scratch = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'wd-trim-'));
const logs = path.join(scratch, '.dojo', 'logs');
let child: ChildProcess | null = null;

afterAll(async () => {
  if (child && child.exitCode === null) {
    const c = child;
    c.kill('SIGKILL');
    await new Promise<void>((r) => { if (c.exitCode !== null || c.signalCode !== null) r(); else c.once('exit', () => r()); });
  }
  fs.rmSync(scratch, { recursive: true, force: true });
});

describe('old launchd output files are trimmed', () => {
  it('a 6 MB platform output file keeps its newest 512 KB; a small one is untouched', async () => {
    fs.mkdirSync(logs, { recursive: true });
    const big = path.join(logs, 'platform.stderr.log');
    const lastLine = 'the newest start refusal line\n';
    fs.writeFileSync(big, Buffer.concat([Buffer.alloc(6 * 1024 * 1024, 'x'), Buffer.from(lastLine)]));
    const small = path.join(logs, 'watchdog.stdout.log');
    fs.writeFileSync(small, 'small file\n');

    child = spawn(process.execPath, ['--import', 'tsx', WATCHDOG_SRC], {
      env: { ...process.env, HOME: scratch, DOJO_URL: 'http://127.0.0.1:9' },
      stdio: 'ignore',
    });
    const end = Date.now() + 15_000;
    while (fs.statSync(big).size > 512 * 1024 && Date.now() < end) await new Promise((r) => setTimeout(r, 100));

    expect(fs.statSync(big).size).toBe(512 * 1024);
    expect(fs.readFileSync(big, 'utf-8').endsWith(lastLine)).toBe(true);
    expect(fs.readFileSync(small, 'utf-8')).toBe('small file\n');
  }, 30_000);
});
