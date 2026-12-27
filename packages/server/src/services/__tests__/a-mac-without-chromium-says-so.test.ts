// The Dojo's Chromium on a disk that lacks it: the agent is told soon and plainly, and an older complete build carries the browser.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from 'node:http';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';

const cache = vi.hoisted(() => process.env.PLAYWRIGHT_BROWSERS_PATH =
  process.env.DOJO_TEST_HOME_ROOT + '/empty-browsers-' + process.pid);
import { chromium } from 'playwright';
import { AgentBrowser } from '../../agent/browser/session.js';
import { fetchChromium, launchOptions } from '../chromium.js';

// Chromium's server, which takes the request and never answers.
const silent = createServer(() => {});
beforeAll(async () => {
  await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve));
  vi.stubEnv('PLAYWRIGHT_DOWNLOAD_HOST', 'http://127.0.0.1:' + (silent.address() as { port: number }).port);
  vi.stubEnv('DOJO_SKIP_SYSTEM_DEPS', '');
});
afterEach(() => vi.stubEnv('VITEST', 'true'));
afterAll(() => { silent.close(); vi.unstubAllEnvs(); fs.rmSync(cache, { recursive: true, force: true }); });

function build(revision: number, complete: boolean) {
  const [, rel] = chromium.executablePath().split(/chromium-\d+\//);
  const root = path.join(cache, 'chromium-' + revision), file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '', { mode: 0o755 });
  if (complete) fs.writeFileSync(path.join(root, 'INSTALLATION_COMPLETE'), '');
  return file;
}

it('browses on the newest complete older build while the right one is missing', async () => {
  build(1000, true);
  const newest = build(1100, true);
  build(1200, false);
  expect((await launchOptions(false)).executablePath).toBe(newest);
  fs.rmSync(cache, { recursive: true });
});

it('names the download, and then its failure, when there is no Chromium at all', async () => {
  vi.stubEnv('VITEST', '');
  const browser = new AgentBrowser('main', { scrub: (t) => t, extract: async (t) => t, describe: async () => '' });
  const browse = () => browser.run({ action: 'navigate', url: 'https://example.com' }, new AbortController().signal);
  await expect(browse()).rejects.toThrow(/Chromium is not on this Mac yet, so no site was opened\. It is still being downloaded/);
  silent.close();
  silent.closeAllConnections();
  await fetchChromium().catch(() => {});   // the download under way ends with its server
  await expect(browse()).rejects.toThrow(/no site was opened\. The download failed/);
});
