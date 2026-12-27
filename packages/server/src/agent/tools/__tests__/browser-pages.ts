// Local pages for tests that drive web_browse through the real tool executor. Import it before anything that loads Playwright.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { afterAll, afterEach, beforeAll } from 'vitest';
import { stripOutsideMarks } from '@dojo/shared';
import { MAIN, scratchDojo } from './scratch-dojo.js';

const realHome = (globalThis as { __dojoRealHomedir?: () => string }).__dojoRealHomedir;
if (realHome && !process.env.PLAYWRIGHT_BROWSERS_PATH) process.env.PLAYWRIGHT_BROWSERS_PATH = realHome() + '/Library/Caches/ms-playwright';

/** Serve pages by path (a function answers by itself) and return the agent's browser calls. */
export async function browserPages(pages: Record<string, string | ((req: IncomingMessage, res: ServerResponse) => void)>) {
  const { text } = await scratchDojo('browser-pages');
  const { closeLive, liveBrowser } = await import('../../browser/live.js');
  const server = createServer((req, res) => {
    const page = pages[req.url!.split('?')[0]];
    if (typeof page === 'function') return page(req, res);
    res.writeHead(page === undefined ? 404 : 200, { 'Content-Type': 'text/html' });
    res.end('<!doctype html><title>Page</title><h1>Page</h1>' + (page ?? ''));
  });
  let site = '';
  beforeAll(async () => {
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    site = 'http://127.0.0.1:' + (server.address() as { port: number }).port;
  });
  afterEach(() => closeLive(MAIN));
  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  });
  const act = async (args: Record<string, unknown>) => stripOutsideMarks(await text(MAIN, 'web_browse', args));
  return {
    act,
    address: (path: string) => site + path,
    open: (path: string) => act({ action: 'navigate', url: site + path }),
    page: () => liveBrowser(MAIN)!.active!.page,
    /** The reference on the one line of a view that holds these words. */
    ref(view: string, words: string) {
      const found = view.split('\n').find((l) => l.includes(words) && /\[r\d+\]/.test(l))?.match(/\[(r\d+)\]/)?.[1];
      if (!found) throw new Error('No control for ' + words + ' in ' + view);
      return found;
    },
  };
}
