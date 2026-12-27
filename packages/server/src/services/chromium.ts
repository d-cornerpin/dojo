// The Chromium the Dojo browses with: Playwright's own build when it is on the disk, else the newest older one,
// while the right one is downloaded. Fetched at every start and at a launch that finds it missing, never by an update.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { setTimeout as after } from 'node:timers/promises';
import { homeDir } from '../home.js';
import { execFile, spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { chromium } from 'playwright';
import { attachIdleBound } from '../child-idle-bound.js';
import { childFailureText } from '../update/child-failure.js';
import { downloadRoomRefusal } from '../update/disk-preflight.js';
import { BrowserFault } from '../agent/browser/observe.js';
import { createLogger } from '../logger.js';

const logger = createLogger('chromium');
const DOWNLOAD_AND_UNPACKED_BYTES = 900_000_000;
let fetching: Promise<void> | null = null;

function binary(shell: boolean, older = false) {
  const want = chromium.executablePath(), match = /^(.*)[/\\]chromium-(\d+)[/\\](.+)$/.exec(want);
  if (!match) return fs.existsSync(want) ? want : undefined;
  const [, cache, rev, rel] = match;
  const dirs = older && fs.existsSync(cache) ? fs.readdirSync(cache).map(s => /^chromium-(\d+)$/.exec(s)?.[1]).filter((n): n is string => !!n && +n < +rev).sort((a, b) => +b - +a) : [rev];
  for (const n of dirs) {
    const root = path.join(cache, (shell ? 'chromium_headless_shell-' : 'chromium-') + n);
    if (!fs.existsSync(path.join(root, 'INSTALLATION_COMPLETE'))) continue;
    const file = path.join(root, shell ? path.dirname(rel).split(path.sep)[0].replace(/^chrome-/, 'chrome-headless-shell-') + '/chrome-headless-shell' : rel);
    try { fs.accessSync(file, fs.constants.X_OK); return file; } catch { continue; }
  }
}
export const chromiumReady = () => !!binary(false) && !!binary(true);

/** Downloads the matching Chromium when it is missing; one run at a time. Older builds stay for a roll back. */
export function fetchChromium(): Promise<void> {
  if (chromiumReady()) return Promise.resolve();
  return fetching ??= (async () => {
    const short = downloadRoomRefusal(DOWNLOAD_AND_UNPACKED_BYTES, 'the Dojo’s Chromium');
    if (short) throw new BrowserFault(short);
    const cli = path.join(path.dirname(createRequire(import.meta.url).resolve('playwright/package.json')), 'cli.js');
    const child = spawn(process.execPath, [cli, 'install', 'chromium'], { env: { ...process.env, PLAYWRIGHT_SKIP_BROWSER_GC: '1' } });
    await attachIdleBound(child, { idleMs: 120_000 }).catch((err: unknown) => { throw new Error(childFailureText(err)); });
    logger.info('Chromium is installed', { path: chromium.executablePath() });
  })().finally(() => { fetching = null; });
}

function marker() {
  return '--dojo-parent-' + createHash('sha256').update(homeDir()).digest('hex').slice(0, 20) + '=';
}
export async function prepareBrowser() {
  if (!mayFetch()) return;
  // A dead server's detached Chromium parent only. Never target a renderer or another home.
  const cache = chromium.executablePath().split(/chromium-\d+/)[0];
  execFile('/bin/ps', ['-axww', '-o', 'pid=,ppid=,command='], { maxBuffer: 8 * 1024 * 1024 }, (err, out) => {
    if (err || !cache) return;
    for (const row of out.split('\n')) {
      const m = /^\s*(\d+)\s+1\s+(.*)/.exec(row);
      if (!m || !m[2].startsWith(cache + 'chromium') || m[2].includes(' --type=')) continue;
      const pid = Number(m[2].split(' ' + marker())[1]?.split(' ')[0]);
      if (!Number.isSafeInteger(pid) || pid < 2) continue;
      try { process.kill(pid, 0); } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ESRCH') try { process.kill(+m[1], 'SIGTERM'); } catch { /* already gone */ }
      }
    }
  });
  await fetchChromium();
}
export const mayFetch = () => !process.env.VITEST && process.env.DOJO_SKIP_SYSTEM_DEPS !== '1';
export async function launchOptions(shell: boolean) {
  const args = [marker() + process.pid];
  if (!chromium.executablePath) return { args };
  const executablePath = binary(shell) ?? binary(shell, true) ?? binary(false) ?? binary(false, true);
  if (!chromiumReady() && mayFetch()) {
    const download = fetchChromium().then(() => '', (e: unknown) => {
      logger.warn('Chromium download failed', { error: String(e), using: executablePath });
      return e instanceof BrowserFault ? e.message : 'The download failed: check the internet connection, then try again.';
    });
    // Long enough to catch a refusal; the download goes on behind it.
    const why = !executablePath && await Promise.race([download, after(5000, 'It is still being downloaded: try again in a few minutes.', { ref: false })]);
    if (why) throw new BrowserFault('The Dojo’s Chromium is not on this Mac yet, so no site was opened. ' + why);
  }
  return { args, executablePath, channel: !executablePath && !shell ? 'chromium' : undefined };
}
