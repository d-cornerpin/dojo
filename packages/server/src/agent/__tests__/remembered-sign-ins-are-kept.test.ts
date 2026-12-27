// A remembered account keeps its sign-ins on a heavy or frozen session, over a kill, and never by losing a damaged file.
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { createServer } from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { homeDir } from '../../home.js';
import { AgentBrowser } from '../browser/session.js';
import type { BrowserAction } from '../browser/contract.js';
import { accounts, configureAccount, loadState } from '../browser/profiles.js';
vi.hoisted(() => {
  const home = (globalThis as { __dojoRealHomedir?: () => string }).__dojoRealHomedir;
  if (home && !process.env.PLAYWRIGHT_BROWSERS_PATH)
    process.env.PLAYWRIGHT_BROWSERS_PATH = home() + '/Library/Caches/ms-playwright';
});
const AGENT = 'rememberer';
const server = createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/html' });
  if (req.url === '/frame') return void res.end('<script>localStorage.setItem("ad","1")</script>');
  if (req.url === '/login') return void res.end('<title>Login</title><script>localStorage.setItem("token","tab")</script>');
  const port = (server.address() as { port: number }).port;
  if (req.url === '/embeds') return void res.end(['ads', 'api.shop'].map((h) => `<iframe src="http://${h}.localhost:${port}/cookie"></iframe>`).join(''));
  if (req.url === '/cookie') return void res.end('<title>Cookie</title><script>document.cookie="from="+location.hostname+"; path=/; SameSite=None; Secure"</script>');
  if (req.url === '/link') return void res.end(`<a target="_blank" href="http://localhost:${port}/login">Sign in</a>`);
  res.end('<title>Shop</title><button>Buy</button>' + (req.url === '/ads' ? `<iframe src="http://localhost:${port}/frame"></iframe>` : ''));
});
let url: string, other: string, session: AgentBrowser;
const at = (host: string) => other.replace('localhost', host + '.localhost');
const act = (a: BrowserAction) => session.exclusive(() => session.run(a, new AbortController().signal), true);
const start = (at = url) => {
  session = new AgentBrowser(AGENT, { scrub: (t) => t, extract: async (t) => t, describe: async () => '' });
  return act({ action: 'navigate', url: at });
};
const inPage = (js: string) => session.active!.page.evaluate(js);
const saved = () => loadState(AGENT, accounts(AGENT).selected!);
const sealed = () => {
  const root = path.join(homeDir(), '.dojo', 'browser-profiles');
  const file = (fs.readdirSync(root, { recursive: true }) as string[]).find((f) => f.endsWith(accounts(AGENT).selected + '.sealed'))!;
  return path.join(root, file);
};
beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  url = `http://127.0.0.1:${port}/`;
  other = `http://localhost:${port}/`;
});
afterEach(async () => {
  await session.close();
  for (const a of accounts(AGENT).accounts) configureAccount(AGENT, 'forget', a.id);
});
afterAll(() => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }));

it('Return works with a frozen tab, and the new sign-in is kept, in cookies and in site storage, until that site is forgotten', async () => {
  await start(other);
  await inPage('localStorage.setItem("older","1")');
  await session.remember('Personal');
  const frozen = session.active!.page;
  const page = await frozen.context().newPage();
  await page.goto(url);
  await act({ action: 'switch_tab', tab: 't2' });
  await inPage('document.cookie="session=new; path=/";localStorage.setItem("token","new")');
  await frozen.evaluate('void setTimeout(()=>{for(;;);},20)');
  await new Promise((done) => setTimeout(done, 200));
  const id = await session.connect('owner', true);
  await session.release('owner', id, true);
  expect(session.control.paused).toBe(false);
  expect(session.signInProblem).toBeUndefined();
  expect(saved()!.cookies.map((c) => c.value)).toContain('new');
  const storage = JSON.stringify(saved()!.origins);
  expect(storage).toContain('token');
  expect(storage).toContain('older');
  await session.forgetSite(new URL(url).origin);
  expect(JSON.stringify(saved())).not.toContain('new');
  expect(JSON.stringify(saved()!.origins)).toContain('older');
}, 30000);

it('only the sites that were opened are named and kept, not the frames inside them', async () => {
  await start(url + 'ads');
  await expect.poll(() => session.active!.page.frames()[1]?.evaluate('localStorage.getItem("ad")')).toBe('1');
  await inPage('localStorage.setItem("token","mine")');
  expect(await session.sites()).toEqual(['127.0.0.1']);
  await session.remember('Personal');
  expect(saved()!.origins.map((o) => o.origin)).toEqual([new URL(url).origin]);
}, 20000);

it('a sign-in on a site that a link opened in a new tab is named and kept', async () => {
  await start(url + 'link');
  await session.remember('Personal');
  await act({ action: 'click', selector: 'a' });
  await expect.poll(() => act({ action: 'tabs' }), { timeout: 8000 }).toContain('/login');
  expect(await session.sites()).toEqual(['127.0.0.1', 'localhost']);
  await session.close();
  expect(JSON.stringify(saved()!.origins)).toContain('"tab"');
}, 20000);

it('a cookie is kept at the next page load, before any orderly close', async () => {
  await start();
  await session.remember('Personal');
  await inPage('document.cookie="session=renewed; path=/"');
  await act({ action: 'navigate', url: url + 'next' });
  await expect.poll(() => saved()?.cookies.map((c) => c.value)).toContain('renewed');
}, 20000);

it('the cookies of the sites that were opened are kept, a sign-in provider among them, and not those of a site inside a page', async () => {
  const hosts = () => saved()!.cookies.map((c) => c.domain).sort();
  await start(at('login') + 'cookie');
  await act({ action: 'navigate', url: at('www.shop') + 'embeds' });
  await expect.poll(async () => (await session.active!.page.context().cookies()).length).toBe(3);
  expect(await session.sites()).toEqual(['login.localhost', 'www.shop.localhost']);
  const context = session.active!.page.context();
  await context.route('http://www.shop.co.uk/', (r) => r.fulfill({ contentType: 'text/html', body: 'Shop' }));
  await act({ action: 'navigate', url: 'http://www.shop.co.uk/' });
  await context.addCookies(['api.shop.co.uk', 'ads.co.uk'].map((domain) => ({ name: 'from', value: domain, domain, path: '/' })));
  await session.remember('Personal');
  expect(hosts()).toEqual(['api.shop.co.uk', 'api.shop.localhost', 'login.localhost']);
  await session.close();
  await start(at('other') + 'cookie');
  await session.close();
  expect(hosts()).toEqual(['api.shop.co.uk', 'api.shop.localhost', 'login.localhost', 'other.localhost']);
}, 30000);

it('a damaged account file is left alone while browsing goes on signed out, and both are told', async () => {
  await start();
  await session.remember('Personal');
  await session.close();
  fs.writeFileSync(sealed(), 'damaged');
  const view = await start();
  expect(view).toContain('Shop');
  expect(view).toContain('could not be opened');
  expect(session.signInProblem).toContain('could not be opened');
  await session.forgetSite(new URL(url).origin);
  await session.close();
  expect(fs.readFileSync(sealed(), 'utf8')).toBe('damaged');
}, 20000);

it('Return works when the sign-ins cannot be written, and both are told', async () => {
  await start();
  await session.remember('Personal');
  const folder = path.dirname(sealed());
  fs.chmodSync(folder, 0o500);
  try {
    const id = await session.connect('owner', true);
    await session.release('owner', id, true);
    expect(session.control.paused).toBe(false);
    expect(session.signInProblem).toContain('could not be saved');
    expect(await act({ action: 'state' })).toContain('could not be saved');
  } finally { fs.chmodSync(folder, 0o700); }
  await act({ action: 'navigate', url });
  await expect.poll(() => session.signInProblem).toBeUndefined();
}, 20000);
