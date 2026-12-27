// A link that opens a new tab takes a helper nowhere it may not go, and one blocked request note is enough.
import { afterAll, expect, it, vi } from 'vitest';
import { createServer } from 'node:http';
import { AgentBrowser } from '../browser/session.js';
import type { BrowserAction } from '../browser/contract.js';
vi.hoisted(() => {
  const home = (globalThis as { __dojoRealHomedir?: () => string }).__dojoRealHomedir;
  if (home && !process.env.PLAYWRIGHT_BROWSERS_PATH)
    process.env.PLAYWRIGHT_BROWSERS_PATH = home() + '/Library/Caches/ms-playwright';
});
const server = createServer((req, res) => {
  const { port } = server.address() as { port: number };
  res.writeHead(200, { 'Content-Type': 'text/html' });
  res.end(req.url === '/start'
    ? `<title>Allowed</title><a target="_blank" href="/fine">Fine</a><a target="_blank" href="http://localhost:${port}/away">Away</a>`
      + [1, 2, 3, 4].map((n) => `<img src="http://localhost:${port}/tracker${n}">`).join('')
    : '<title>Page</title><button>Press</button>');
});
const session = new AgentBrowser('helper', {
  helper: true, scrub: (t) => t, extract: async (t) => t, describe: async () => '',
  allowed: async (u) => { if (new URL(u).hostname === 'localhost') throw new Error('forbidden'); },
});
const act = (a: BrowserAction) => session.exclusive(() => session.run(a, new AbortController().signal), true);
afterAll(async () => {
  await session.close();
  server.closeAllConnections();
  server.close();
});
it('closes the tab of a site outside the list, keeps an allowed one, and says each once', async () => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  const first = await act({ action: 'navigate', url: `http://127.0.0.1:${port}/start` });
  expect(first.split('A request was blocked').length - 1).toBe(1);
  await act({ action: 'click', selector: 'text=Fine' });
  await expect.poll(() => act({ action: 'tabs' })).toContain('/fine');
  let seen = await act({ action: 'click', selector: 'text=Away' });
  await expect.poll(async () => (seen += await act({ action: 'state' })), { timeout: 5000 }).toContain('A new tab outside the allowed sites was closed.');
  const tabs = await act({ action: 'tabs' });
  expect(tabs).toContain('/fine');
  expect(tabs).not.toContain('/away');
}, 20000);
