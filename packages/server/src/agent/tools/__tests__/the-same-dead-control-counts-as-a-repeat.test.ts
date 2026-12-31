// On a page, the same act on a control that does nothing is a repeat, though every look gives the control a new ID.
// Acts on different controls, and acts that move something, are not. A real headless page, through the execute step.
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { createServer } from 'node:http';
import { scratchDojo, MAIN } from './scratch-dojo.js';

const realHome = (globalThis as { __dojoRealHomedir?: () => string }).__dojoRealHomedir;
if (realHome && !process.env.PLAYWRIGHT_BROWSERS_PATH) process.env.PLAYWRIGHT_BROWSERS_PATH = realHome() + '/Library/Caches/ms-playwright';

vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
await scratchDojo('dead-control');
const { getDb } = await import('../../../db/connection.js');
const { closeLive, liveBrowser } = await import('../../browser/live.js');
const { openTurnContext, endTurnContext } = await import('../../turn-context.js');
const { forgetRepeats, freshResults, liftRepeatStops } = await import('../../v2/repeat-rule.js');
const { runExecute } = await import('../../v2/steps/execute/index.js');
const { call, ctxFor, freshState } = await import('../../v2/steps/execute/__tests__/helpers/stop-scenario.js');

let html = '';
const server = createServer((_, res) => { res.setHeader('Content-Type', 'text/html'); res.end(html); });
beforeAll(() => new Promise<void>((ok) => { server.listen(0, '127.0.0.1', () => ok()); }));
let turn: ReturnType<typeof openTurnContext>;
beforeEach(() => { forgetRepeats(MAIN); turn = openTurnContext(MAIN); });
afterAll(async () => { endTurnContext(MAIN); await closeLive(MAIN); server.closeAllConnections(); server.close(); });

async function browse(args: Record<string, unknown>): Promise<string> {
  const ctx = { ...ctxFor(MAIN, [call('web_browse', args)]), turnCtx: turn, db: getDb() };
  const out = await runExecute(freshState(MAIN), ctx);
  if (out.directive !== 'proceed') throw new Error(out.directive);
  return String(out.turnToolResults[0].content);
}
const open = (body: string) => {
  html = '<!doctype html><title>T</title>' + body;
  return browse({ action: 'navigate', url: 'http://127.0.0.1:' + (server.address() as { port: number }).port });
};
const page = () => liveBrowser(MAIN)!.active!.page;
const refs = (view: string, words: string) => [...view.matchAll(/\[(r\d+)\] ([^\n]*)/g)].filter((m) => m[2].includes(words)).map((m) => m[1]);
/** Up to six acts, each chosen from the view before it; how many ran before the engine stopped one. */
async function acts(view: string, act: (view: string, i: number) => Record<string, unknown>): Promise<number> {
  for (let i = 0; i < 6; i++) {
    view = await browse(act(view, i));
    if (view.includes('not run')) return i;
  }
  return 6;
}

it('stops the same dead button after four clicks, however its ID is spelled', async () => {
  const view = await open('<button onclick="window.hits=(window.hits||0)+1">Pay</button><button>Other</button>');
  const spelled = [(r: string) => r, (r: string) => `[${r}]`, (r: string) => r.slice(1), (r: string) => Number(r.slice(1))];
  expect(await acts(view, (v, i) => ({ action: 'click', ref: spelled[i % 4](refs(v, 'Pay')[0]) }))).toBe(4);
  expect(await page().evaluate('window.hits')).toBe(4);
}, 30000);

it('stops only the dead button: another one still runs, and so does the same one after a lift', async () => {
  let view = await open('<button>Pay</button><button>Other</button>');
  for (let i = 0; i < 4; i++) view = await browse({ action: 'click', ref: refs(view, 'Pay')[0] });
  expect(view).toContain('the engine has stopped this call');
  view = await browse({ action: 'click', ref: refs(view, 'Other')[0] });
  expect(view).toContain('Clicked.');
  expect(await browse({ action: 'click', ref: refs(view, 'Pay')[0] })).toContain('not run');
  expect(liftRepeatStops(MAIN, 'the site needs several clicks').isError).toBe(false);
  expect(await browse({ action: 'click', ref: refs(view, 'Pay')[0] })).toContain('Clicked.');
}, 30000);

it('stops a dead button that is named by its words as it stops one chosen by number', async () => {
  const view = await open('<button onclick="window.hits=(window.hits||0)+1">Pay</button>');
  expect(await acts(view, () => ({ action: 'click', name: 'Pay' }))).toBe(4);
  expect(await page().evaluate('window.hits')).toBe(4);
}, 30000);

const filler = '<p>one line of a long page</p><p>another line of a long page</p>'.repeat(60);
it.each([
  ['a number on the page', '<h2 id=n>0</h2>', 'n.textContent=+n.textContent+1'],
  ['a number far below what is shown', filler + '<h2 id=n>0</h2>', 'n.textContent=+n.textContent+1'],
  ['the contents of a field', '<input id=n type=number aria-label=Guests value=0>', 'n.value=+n.value+1'],
  ['a time', '<h2 id=n>1:00 PM</h2>', "n.textContent=parseInt(n.textContent)+1+':00 PM'"],
])('lets a button run on that changes %s', async (_, body, change) => {
  const view = await open(`<button onclick="${change}">Add</button>${body}`);
  expect(await acts(view, (v) => ({ action: 'click', ref: refs(v, 'Add')[0] }))).toBe(6);
}, 30000);

it('does not hold a click, a look or a scroll on the next page for what was repeated on this one', async () => {
  let view = await open('<button>Continue</button>');
  for (let i = 0; i < 4; i++) view = await browse({ action: 'click', ref: refs(view, 'Continue')[0] });
  for (const action of ['scroll', 'state']) for (let i = 0; i < 4; i++) view = await browse({ action });
  expect(view).toContain('the engine has stopped this call');
  view = await browse({ action: 'navigate', url: page().url() + 'next' });
  expect(await browse({ action: 'click', ref: refs(view, 'Continue')[0] })).toContain('Clicked.');
  expect(await browse({ action: 'scroll' })).toContain('Scrolled from');
  expect(await browse({ action: 'state' })).not.toContain('not run');
}, 30000);

it('stops a form filled again and again that the page keeps emptying, though every look gives its fields new IDs', async () => {
  const view = await open('<label>City <input oninput="this.value=\'\'"></label>');
  expect(await acts(view, (v) => ({ action: 'fill', fields: [{ ref: refs(v, 'City')[0], text: 'Rome' }] }))).toBe(4);
}, 30000);

const rows = (control: string) => '<ul>' + ['Pen', 'Cup', 'Hat', 'Bag', 'Box', 'Mug'].map((x) => `<li>${x} ${control}</li>`).join('') + '</ul>';
it.each([
  ['click', '<button>Like</button>', 'Like', {}],
  ['select', '<select aria-label=Size><option>Small</option></select>', 'Size', { option: 'Small' }],
])('lets a %s on the same control of six rows run', async (action, control, words, more) => {
  const view = await open(rows(control));
  expect(await acts(view, (v, i) => ({ action, ref: refs(v, words)[i], ...more }))).toBe(6);
}, 30000);

it('lets six arrow presses on one slider run', async () => {
  const view = await open('<label>Volume <input type=range min=0 max=10 value=0></label>');
  expect(await acts(view, (v) => ({ action: 'press', ref: refs(v, 'Volume')[0], key: 'ArrowRight' }))).toBe(6);
  expect(await page().locator('input').inputValue()).toBe('6');
}, 30000);

const box = '<div style="height:300px;overflow:auto"><div style="height:9000px"></div></div>';
it.each([
  ['a long page', '<div style="height:9000px"></div>', 6],
  ['a long box', box, 6],
  ['a page that does not move', '', 4],
])('on %s, scrolls run as long as they move it', async (_, body, ran) => {
  const view = await open('<button>Map</button>' + body);
  expect(await acts(view, () => ({ action: 'scroll' }))).toBe(ran);
}, 30000);

it('does not take a second look at an unchanged page for a job moving, also with another look between', async () => {
  await open('<button>Pay</button>');
  const moved: number[] = [];
  for (const [i, query] of ['pay', 'other', 'pay'].entries()) {
    turn = Object.assign(openTurnContext(MAIN), { turnNumber: 7 + i, servedJob: 'job-1' });
    await browse({ action: 'state', query });
    moved.push(freshResults(MAIN, turn));
  }
  expect(moved).toEqual([1, 1, 0]);
}, 30000);

it('counts a page of the list by its place, though every look gives the next page a new ID', async () => {
  await open('<button>Pay</button>'.repeat(3) + Array.from({ length: 300 }, (_, i) => `<p>Line ${i} of a long page</p>`).join(''));
  const next = (v: string) => v.match(/cursor (p\d+)/)![1];
  for (let i = 0; i < 4; i++) {
    const second = await browse({ action: 'state', cursor: next(await browse({ action: 'state', query: 'line' })) });
    if (i === 3) expect(second).toContain('the engine has stopped this call');
    if (i === 0) expect(await browse({ action: 'state', cursor: next(second) })).not.toBe(second);
  }
}, 30000);
