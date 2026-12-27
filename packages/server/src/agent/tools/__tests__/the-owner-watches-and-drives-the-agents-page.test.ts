// The panel's side of the browser, through its route and a real page: the picture, the owner's taps and typing, and Return.
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { createServer } from 'node:http';
import { Hono } from 'hono';
vi.hoisted(() => {
  const home = (globalThis as { __dojoRealHomedir?: () => string }).__dojoRealHomedir;
  if (home && !process.env.PLAYWRIGHT_BROWSERS_PATH)
    process.env.PLAYWRIGHT_BROWSERS_PATH = home() + '/Library/Caches/ms-playwright';
});
import { scratchDojo, MAIN } from './scratch-dojo.js';

vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
const { text } = await scratchDojo('browser-view');
const { closeLive, liveBrowser } = await import('../../browser/live.js');
const { browserRouter } = await import('../../../gateway/routes/browser.js');
const app = new Hono();
app.route('/api/browser', browserRouter);

const pages: Record<string, string> = {
  '/still': '<h1>Nothing moves here</h1>',
  '/font': '<style>@font-face{font-family:Late;src:url(/never)}h1{font-family:Late}</style><h1>Welcome</h1>',
  // Each box hands the cursor on a moment after its digit.
  '/code': '<input maxlength=1>'.repeat(6) +
    '<script>const b=[...document.querySelectorAll("input")];b.forEach((e,i)=>e.oninput=()=>setTimeout(()=>b[i+1]?.focus(),60));b[0].focus()</script>',
  '/stay': '<h1>Your order</h1><script>setTimeout(()=>confirm("Are you still there?"),1500)</script>',
  '/ask': '<button style="position:fixed;inset:0;width:100%" onclick="this.textContent=confirm(\'Pay now?\')">Pay</button>',
};
const server = createServer((req, res) => {
  if (req.url === '/never') return;
  res.writeHead(200, { 'Content-Type': 'text/html' });
  res.end('<!doctype html><title>Page</title>' + (pages[req.url!] ?? ''));
});
let site: string;
beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  site = 'http://127.0.0.1:' + (server.address() as { port: number }).port;
});
afterEach(() => closeLive(MAIN));
afterAll(() => { server.closeAllConnections(); server.close(); });

const post = (body: unknown) => app.request('/api/browser/control', {
  method: 'POST',
  headers: { Origin: 'http://localhost', Host: 'localhost', 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});
const page = () => liveBrowser(MAIN)!.active!.page;
async function takeOver(path: string, width?: number) {
  await text(MAIN, 'web_browse', { action: 'navigate', url: site + path });
  return connect({ width });
}
async function connect(how: { width?: number; recover?: string }) {
  const { data } = await (await post({ op: 'connect', take: true, ...how })).json() as { data: { id: string } };
  return data.id;
}
/** The pictures the panel receives in `ms`, asking as the panel does. */
async function pictures(id: string, ms: number, after = 0) {
  let count = 0;
  for (const end = Date.now() + ms; Date.now() < end;) {
    const res = await post({ op: 'frame', id, after });
    if (res.status !== 200) continue;
    count++;
    after = Number(res.headers.get('X-View-Seq'));
  }
  return { count, after };
}
const seenEpoch = async (id: string) => Number((await post({ op: 'frame', id, after: 0 })).headers.get('X-View-Epoch'));
const within = <T>(ms: number, work: Promise<T>) => Promise.race([work, new Promise<'still waiting'>((r) => setTimeout(r, ms, 'still waiting'))]);

it('sends one picture of a still page, and the next one when the page changes', async () => {
  const id = await takeOver('/still');
  const first = await pictures(id, 1500);
  const still = await pictures(id, 2000, first.after);
  expect(still.count).toBe(0);
  await page().evaluate('document.querySelector("h1").textContent="Now it moved"');
  expect((await pictures(id, 2000, still.after)).count).toBeGreaterThan(0);
}, 30_000);

it('shows a page whose font never arrives', async () => {
  const id = await takeOver('/font');
  expect((await pictures(id, 2500)).count).toBeGreaterThan(0);
}, 30_000);

it('gives a frozen page back from a phone', async () => {
  const id = await takeOver('/still', 390);
  await page().evaluate('setTimeout(()=>{for(;;);},0)');
  const back = await within(8000, post({ op: 'leave', id, resume: true }));
  expect(back).not.toBe('still waiting');
  expect((back as Response).status).toBe(200);
  expect(liveBrowser(MAIN)!.control.paused).toBe(false);
}, 30_000);

it('says that the Mac window could not open when the page is frozen, and holds nobody up', async () => {
  const id = await takeOver('/still');
  await page().evaluate('localStorage.setItem("kept","1");void setTimeout(()=>{for(;;);},20)');
  await new Promise((done) => setTimeout(done, 200));
  const res = await within(12000, post({ op: 'window', id }));
  expect(res).not.toBe('still waiting');
  expect(await (res as Response).json()).toMatchObject({ error: expect.stringContaining('The original tab is still available') });
}, 25000);

it('puts every digit of a code in its own box when the site moves the cursor late', async () => {
  const id = await takeOver('/code', 390);
  const epoch = await seenEpoch(id);
  expect((await post({ op: 'input', id, epoch, seq: 1, event: { kind: 'text', text: '123456' } })).status).toBe(200);
  expect(await page().evaluate('[...document.querySelectorAll("input")].map(e=>e.value).join("")')).toBe('123456');
}, 30_000);

it('counts a tap that opens a site question as made, and shows the page again after the answer', async () => {
  const id = await takeOver('/ask', 390);
  const epoch = await seenEpoch(id);
  expect((await post({ op: 'input', id, epoch, seq: 1, event: { kind: 'click', x: 0.5, y: 0.5 } })).status).toBe(200);
  await post({ op: 'leave', id, resume: false });
  const again = await connect({ width: 390, recover: id });
  const { data } = await (await post({ op: 'controls', id: again })).json() as { data: { dialog: { token: string } } };
  expect((await post({ op: 'answer', id: again, token: data.dialog.token, yes: true })).status).toBe(200);
  expect(await page().textContent('button')).toBe('true');
  expect((await pictures(again, 3000)).count).toBeGreaterThan(0);
}, 40_000);

it('shows the page after the answer to a site question that changes nothing on it', async () => {
  const id = await takeOver('/stay', 390);
  await vi.waitFor(() => expect(liveBrowser(MAIN)!.control.dialog).toBeDefined(), 5000);
  await post({ op: 'leave', id, resume: false });
  const again = await connect({ width: 390, recover: id });
  const { data } = await (await post({ op: 'controls', id: again })).json() as { data: { dialog: { token: string } } };
  expect((await pictures(again, 1000)).count, 'he reads the question first').toBe(0);
  expect((await post({ op: 'answer', id: again, token: data.dialog.token, yes: true })).status).toBe(200);
  expect((await pictures(again, 3000)).count).toBeGreaterThan(0);
}, 40_000);
