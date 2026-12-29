import { expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { setTimeout as pause } from 'node:timers/promises';
import { chromium } from 'playwright';
import { chromiumReady } from '../../services/chromium.js';
import { getBrowser } from '../site-snapshot.js';
import { pageProblems } from '../canvas-view.js';

vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn(), stampPersistedRow: (e: unknown) => e }));

// Stop only the test worker's own directly spawned, marked headless browser.
function owned() {
  const cache = chromium.executablePath().split(/\/chromium-\d+\//)[0];
  if (!path.isAbsolute(cache)) throw Error('Unknown browser cache');
  const rows = execFileSync('/bin/ps', ['-axww', '-o', 'pid=,ppid=,command='], { encoding: 'utf8', maxBuffer: 8 << 20 });
  return rows.split('\n').flatMap(line => {
    const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (!m || +m[2] !== process.pid || !m[3].startsWith(cache + '/') || !m[3].includes('/chrome-headless-shell ') ||
        !m[3].includes('--dojo-parent-') || !m[3].includes('=' + process.pid + ' ')) return [];
    return [+m[1]];
  });
}
it.runIf(chromiumReady() && process.platform !== 'win32')('recovers from a stopped Chromium without waiting for an idle clock', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stall-fixture-'));
  const file = path.join(dir, 'ok.html');
  fs.writeFileSync(file, '<p>fixture</p>');
  const original = await getBrowser();
  let replacement: typeof original | undefined;
  let pid: number | undefined;
  try {
    expect(await pageProblems(file)).toEqual([]);
    expect(owned()).toHaveLength(1);
    pid = owned()[0];
    process.kill(pid, 'SIGSTOP');
    const start = Date.now();
    expect((await pageProblems(file))[0]).toContain('Page check unavailable');
    expect(Date.now() - start).toBeLessThan(20000);
    replacement = await getBrowser();
    expect(replacement).not.toBe(original);
    expect(await pageProblems(file)).toEqual([]);
  } finally {
    if (pid && owned().includes(pid)) process.kill(pid, 'SIGCONT');
    await Promise.allSettled([original.close(), replacement?.close()]);
    fs.rmSync(dir, { recursive: true, force: true });
  }
  await pause(500);
  expect(owned()).toEqual([]);
}, 40000);

it.runIf(chromiumReady())('identifies a renderer crash as a broken page', async () => {
  const file = path.join(os.tmpdir(), 'crash-' + process.pid + '.html');
  fs.writeFileSync(file, '<p>fixture</p>');
  const b = await getBrowser();
  const opening = b.newContext.bind(b);
  const spy = vi.spyOn(b, 'newContext').mockImplementationOnce(async opts => {
    const c = await opening(opts);
    c.once('page', p => {
      void c.newCDPSession(p).then(session => session.send('Page.crash')).catch(() => {});
    });
    return c;
  });
  try { expect((await pageProblems(file))[0]).toContain('crashed'); }
  finally { spy.mockRestore(); await b.close(); fs.unlinkSync(file); }
}, 30000);
