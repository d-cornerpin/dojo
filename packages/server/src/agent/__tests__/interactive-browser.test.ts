import { afterAll, afterEach, beforeAll, describe, it, expect } from 'vitest';
import { createServer } from 'node:http';
import { AgentBrowser } from '../browser/session.js';
import { browserArgs, type BrowserAction } from '../browser/contract.js';
import { accounts, configureAccount } from '../browser/profiles.js';
import { stripOutsideMarks, outsideSpan } from '../../tools/external-content.js';
vi.hoisted(() => {
  const home = (globalThis as { __dojoRealHomedir?: () => string }).__dojoRealHomedir;
  if (home && !process.env.PLAYWRIGHT_BROWSERS_PATH)
    process.env.PLAYWRIGHT_BROWSERS_PATH = home() + '/Library/Caches/ms-playwright';
});
import { vi } from 'vitest';

const markup =
  '<!doctype html><html><title>Journey</title><body>' +
  '<h1>Journey</h1><label>From<input value="synthetic-city"></label>' +
  '<label>Code<input type="password" value="synthetic-otp"></label>' +
  '<label>Class<select><option>Coach</option><option>Quiet</option></select></label>' +
  '<label><input type="checkbox">Flexible</label>' +
  '<div role="group" aria-label="Morning"><button onclick="document.title=1">Choose</button></div>' +
  '<div role="group" aria-label="Evening"><button onclick="document.title=2">Choose</button></div>' +
  '<button id="change" onclick="document.title=3">Preview</button>' +
  '<a target="_blank" href="/other">Other</a>' +
  '<a href="/pdf" download="itinerary.pdf">Download</a>' +
  '<a href="/bad" download="bad.pdf">Corrupt</a>' +
  '<iframe srcdoc="<button onclick=&quot;this.textContent=123&quot;>Tea</button>"></iframe>' +
  '</body></html>';
const server = createServer((req, res) => {
  if (req.url === '/redirect') {
    res.writeHead(302, { Location: '/other' });
    res.end();
    return;
  }
  if (req.url === '/stall') return;
  if (req.url === '/loop') {
    res.end('<script>while(true){}</script>');
    return;
  }
  if (req.url === '/pdf' || req.url === '/bad') {
    res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Disposition': 'attachment' });
    res.end(req.url === '/pdf' ? '%PDF-1.4\nfixture' : 'bad');
    return;
  }
  res.writeHead(200, { 'Content-Type': 'text/html' });
  res.end(req.url === '/other' ? '<title>Other</title><button>Close me</button>' : markup);
});
let url: string;
let session: AgentBrowser;
const open = () =>
  (session = new AgentBrowser('traveller', {
    scrub: (t) => t,
    extract: async (t) => t,
    describe: async () => 'picture',
  }));
const act = (a: BrowserAction) => session.exclusive(() => session.run(a, new AbortController().signal), true);
const start = async () => {
  open();
  return act({ action: 'navigate', url });
};
function ref(view: string, text: string) {
  const line = stripOutsideMarks(view)
    .split('\n')
    .find((l) => l.includes(text) && /\[r\d+\]/.test(l));
  const key = line?.match(/\[(r\d+)\]/)?.[1];
  if (!key) throw new Error('Missing ' + text + ' in ' + view);
  return key;
}
describe('the interactive browser contract', () => {
  it('requires exact action fields', () => {
    for (const bad of [
      { action: 'click' },
      { action: 'click', ref: '1', selector: 'a' },
      { action: 'extract' },
      { action: 'state', query: 'x', cursor: 'c' },
      { action: 'state', path: '/x' },
      { action: 'scroll', scroll_amount: -1 },
    ])
      expect(browserArgs.safeParse(bad).success).toBe(false);
    expect(browserArgs.parse({ action: 'type', ref: '1.2', text: '' }).text).toBe('');
  });
});
describe('interactive browser on a local fixture', () => {
  beforeAll(async () => {
    await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
    url = 'http://127.0.0.1:' + (server.address() as { port: number }).port + '/';
  });
  afterEach(async () => {
    await session?.close();
  });
  afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  it('omits editable values, verifies native controls and disambiguates groups', async () => {
    let view = await start();
    expect(view).not.toMatch(/synthetic-city|synthetic-otp/);
    const old = ref(view, 'From');
    view = await act({ action: 'type', ref: old, text: 'draft-only' });
    expect(view).not.toContain('draft-only');
    await expect(act({ action: 'click', ref: old })).rejects.toThrow('STALE');
    view = await act({ action: 'select', ref: ref(view, 'Class'), option: 'Quiet' });
    view = await act({ action: 'check', ref: ref(view, 'Flexible'), checked: true });
    view = await act({ action: 'click', ref: ref(view, 'Evening >') });
    expect(await session.active!.page.title()).toBe('2');
    view = await act({ action: 'click', ref: ref(view, 'Tea') });
    expect(view).toContain('123');
    expect(await session.active!.page.getByLabel('Flexible').isChecked()).toBe(true);
  });
  it('refuses a semantic change to the same node', async () => {
    const view = await start();
    await session.active!.page.evaluate('document.getElementById("change").textContent="Buy"');
    await expect(act({ action: 'click', ref: ref(view, 'Preview') })).rejects.toThrow('STALE');
    expect(await session.active!.page.title()).toBe('Journey');
  });
  it('reads prose and retires references after a nearby price or link destination changes', async () => {
    const view = await start();
    const p = session.active!.page;
    await p.evaluate('document.querySelector("a").href="/changed"');
    await expect(act({ action: 'click', ref: ref(view, 'Other') })).rejects.toThrow('STALE');
    await p.setContent('<fieldset><legend>Evening</legend><p>$44</p><button>Buy</button></fieldset>');
    const before = await act({ action: 'state' });
    expect(before).toContain('Evening $44');
    await p.evaluate('document.querySelector("p").textContent="$99"');
    await expect(act({ action: 'click', ref: ref(before, 'Buy') })).rejects.toThrow(/CHANGED.*44.*99/);
    expect(await act({ action: 'click', ref: ref(await act({ action: 'state' }), 'Buy') })).toContain('Clicked');
  });
  it('cancels a queued operation when the owner takes control and retires refs on return', async () => {
    const view = await start();
    let unlock!: () => void;
    const pending = session.exclusive(
      () =>
        new Promise<void>((resolve) => {
          unlock = resolve;
        }),
    );
    await Promise.resolve();
    const queued = act({ action: 'type', ref: ref(view, 'From'), text: 'wrong' });
    const connect = session.connect('one', true);
    unlock();
    await pending;
    await expect(queued).rejects.toThrow('OWNER_ACTIVE');
    const id = await connect;
    await session.release('one', id, true);
    await expect(act({ action: 'click', ref: ref(view, 'Preview') })).rejects.toThrow('STALE');
    expect(await session.active!.page.getByLabel('From').inputValue()).toBe('synthetic-city');
  });
  it('keeps the opener, binds private downloads and rejects a mislabeled PDF', async () => {
    let view = await start();
    await act({ action: 'click', ref: ref(view, 'Other') });
    await expect.poll(() => act({ action: 'tabs' })).toContain('t2');
    await act({ action: 'switch_tab', tab: 't2' });
    view = await act({ action: 'close_tab', tab: 't2' });
    view = await act({ action: 'click', ref: ref(view, 'Download') });
    await expect.poll(() => act({ action: 'downloads' })).toContain('ready');
    await act({ action: 'click', ref: ref(view, 'Corrupt') });
    await expect.poll(() => act({ action: 'downloads' })).toContain('failed');
  });
  it('opens a popup from a scaled owner click and lets only that controller return to the draft', async () => {
    const view = await start();
    await act({ action: 'type', ref: ref(view, 'From'), text: 'preserved' });
    const p = session.active!.page;
    const id = await session.connect('one', true);
    const frame = session.control.read('one', id)!;
    const link = (await p.getByText('Other', { exact: true }).boundingBox())!;
    const viewport = p.viewportSize()!;
    await session.control.input('one', id, frame.epoch, 1, {
      kind: 'click',
      x: (link.x + link.width / 2) / viewport.width,
      y: (link.y + link.height / 2) / viewport.height,
    });
    await expect.poll(() => session.ownerTabs.length).toBe(2);
    await expect(session.switchOwnerTab('two', id, 't2')).rejects.toThrow();
    const popup = await session.switchOwnerTab('one', id, 't2');
    expect(() => session.control.read('one', id)).toThrow();
    expect(session.active?.id).toBe('t2');
    await expect(act({ action: 'state' })).rejects.toThrow('OWNER_ACTIVE');
    await session.active!.page.close();
    await expect.poll(() => session.active?.id).toBe('t1');
    const back = await session.connect('one', true, 390, popup);
    await session.release('one', back, true);
    expect(session.active!.page).toBe(p);
    expect(await p.getByLabel('From').inputValue()).toBe('preserved');
  });
  it('streams the same draft and rejects stale controller input and automation', async () => {
    let view = await start();
    await act({ action: 'type', ref: ref(view, 'From'), text: 'draft' });
    const page = session.active!.page;
    await page.getByLabel('From').focus();
    await page.keyboard.press('End');
    const id = await session.connect('one', true);
    await expect.poll(() => session.control.read('one', id)?.jpeg[0]).toBe(255);
    const f = session.control.read('one', id)!;
    await expect(session.connect('two', false)).rejects.toThrow();
    await expect(act({ action: 'state' })).rejects.toThrow('OWNER_ACTIVE');
    await session.control.input('one', id, f.epoch, 1, { kind: 'text', text: ' edited' });
    await expect(session.control.input('one', id, f.epoch, 1, { kind: 'text', text: 'again' })).rejects.toThrow();
    await session.release('one', id, true);
    expect(() => session.control.read('one', id)).toThrow();
    expect(await page.getByLabel('From').inputValue()).toBe('draft edited');
    expect(session.active!.page).toBe(page);
    await act({ action: 'state' });
  });
  it('takes control from another device, scales the viewport and invalidates the previous ticket', async () => {
    await start();
    const first = await session.connect('desk', true);
    const phone = await session.connect('phone', true, 390);
    expect(session.active!.page.viewportSize()?.width).toBe(390);
    expect(() => session.control.read('desk', first)).toThrow();
    expect(session.control.canRecover('desk', first)).toBe(false);
    await session.release('phone', phone, true);
    expect(session.active!.page.viewportSize()?.width).toBe(1280);
  });
  it('keeps ordinary numbers, plain confirmation text, addresses and repeated controls', async () => {
    await start();
    const p = session.active!.page;
    await p.setContent(
      '<div>Order A-17 confirmed</div><p>Price $24</p><label>Seats<input></label><a href="/ticket?seat=2&token=unsafe">Ticket</a><button>Buy</button><button>Buy</button>',
    );
    const v = await act({ action: 'state' });
    expect(v).toContain('A-17 confirmed');
    expect(v).toContain('item 2 of 2');
    const after = await act({ action: 'type', ref: ref(v, 'Seats'), text: '2' });
    expect(after).toContain('$24');
    const link = await act({ action: 'link', ref: ref(after, 'Ticket') });
    expect(link).toContain('/ticket?seat=2');
    expect(link).not.toContain('unsafe');
  });
  it('paginates and searches without silently reusing a changed cursor', async () => {
    await start();
    await session.active!.page.setContent(
      Array.from({ length: 240 }, (_, i) => '<button>Choice ' + i + '</button>').join(''),
    );
    const view = await act({ action: 'state' });
    const cursor = view.match(/cursor (p\d+)/)?.[1];
    expect(cursor).toBeTruthy();
    const next = await act({ action: 'state', cursor });
    expect(next).not.toContain('"Choice 0"');
    expect(await act({ action: 'state', query: 'Choice 233' })).toContain('Choice 233');
    await expect(act({ action: 'state', cursor })).rejects.toThrow('STALE');
  });
  it.each(['stall', 'loop'])(
    'Stop, navigate, take over and end after %s',
    async (bad) => {
      await start();
      const stop = new AbortController();
      const op = session.exclusive(() => session.run({ action: 'navigate', url: url + bad }, stop.signal), true);
      setTimeout(() => stop.abort(), 300);
      await expect(op).rejects.toThrow(/Stopped|closed/);
      if (session.closed) open();
      expect(await act({ action: 'navigate', url })).toContain('Journey');
      const id = await session.connect('one', true, 390);
      expect(session.control.read('one', id)?.width).toBe(390);
      await session.close();
      expect(session.closed).toBe(true);
    },
    15000,
  );
  it('allows an explicit Yes, fences tabs and hides a reflected password', async () => {
    await start();
    const p = session.active!.page;
    await p.setContent(
      '<title>External title</title><input type=password aria-label=Key oninput="document.title=this.value"><button onclick="if(confirm(1))document.title=2">Yes</button>',
    );
    expect(await act({ action: 'tabs' })).toContain(outsideSpan('External title ' + url));
    const view = await act({ action: 'state' });
    const result = await act({ action: 'type', ref: ref(view, 'Key'), text: 'long-test-password' });
    expect(result).not.toContain('long-test-password');
    await act({ action: 'click', ref: ref(result, 'Yes'), accept: true });
    expect(await p.title()).toBe('2');
  });
  it('checks page identity again before filling a saved login', async () => {
    const view = await start();
    await expect(
      session.run(
        { action: 'type', ref: ref(view, 'From'), text: 'secret-login' },
        new AbortController().signal,
        url + 'other',
      ),
    ).rejects.toThrow('login target');
    expect(await session.active!.page.getByLabel('From').inputValue()).not.toBe('secret-login');
  });
  it('keeps renewed session cookies and the second site through Mac transfer and relaunch', async () => {
    await start();
    const set = (value: string) => session.active!.page.evaluate('document.cookie="session=' + value + '; path=/"');
    const cookie = () => session.active!.page.evaluate('document.cookie');
    await set('one');
    await session.remember('Mac account');
    const id = accounts('traveller').selected!;
    try {
      await session.openWindow(new AbortController().signal);
      expect(await cookie()).toContain('session=one');
      await set('renewed');
      const other = url.replace('127.0.0.1', 'localhost');
      await act({ action: 'navigate', url: other });
      await set('two');
      expect(await session.sites()).toEqual(expect.arrayContaining(['127.0.0.1', 'localhost']));
      await session.close();
      await start();
      expect(await cookie()).toContain('session=renewed');
      await act({ action: 'navigate', url: other });
      expect(await cookie()).toContain('session=two');
      await session.close();
      session = new AgentBrowser('traveller', {
        helper: true,
        scrub: (s) => s,
        extract: async (s) => s,
        describe: async () => '',
      });
      await act({ action: 'navigate', url });
      expect(await cookie()).toBe('');
    } finally {
      await session.close();
      configureAccount('traveller', 'forget', id);
    }
  }, 20000);
  it('rejects denied helper addresses and checks redirect hops without denying assets', async () => {
    let assets = 0;
    session = new AgentBrowser('helper', {
      helper: true,
      scrub: (s) => s,
      extract: async (s) => s,
      describe: async () => '',
      allowed: async (u, top = true) => {
        if (!top) assets++;
        else if (u.endsWith('other')) throw Error('forbidden');
      },
    });
    await expect(act({ action: 'navigate', url: url + 'other' })).rejects.toThrow('permissions');
    expect(await act({ action: 'navigate', url })).toContain('Journey');
    await session.active!.page.evaluate("fetch('/other').then(r=>r.text())");
    expect(assets).toBeGreaterThan(0);
    await expect(act({ action: 'navigate', url: url + 'redirect' })).rejects.toThrow(/BLOCKED|ERR_FAILED/);
  }, 15000);
  it('remembers after sign-in without replacing the form and clears that site', async () => {
    await start();
    const p = session.active!.page;
    await p.evaluate('localStorage.setItem("sample","yes")');
    await p.getByLabel('From').fill('Draft');
    await session.remember('Personal');
    const id = accounts('traveller').selected!;
    try {
      expect(await p.getByLabel('From').inputValue()).toBe('Draft');
      await session.close();
      await start();
      expect(await session.active!.page.evaluate('localStorage.getItem("sample")')).toBe('yes');
      await session.forgetSite(new URL(url).origin);
      await session.close();
      await start();
      expect(await session.active!.page.evaluate('localStorage.getItem("sample")')).toBeNull();
    } finally {
      await session.close();
      configureAccount('traveller', 'forget', id);
    }
  }, 30000);
  it('answers a dialog and operates a real select and date field on a phone-sized tab', async () => {
    await start();
    const p = session.active!.page;
    await p.setContent('<select><option>One</option><option>Two</option></select><input type=date>');
    await p.locator('select').focus();
    let id = await session.connect('phone', true, 390);
    const ctrl = session.control;
    expect(ctrl.field?.choices).toEqual(['One', 'Two']);
    await ctrl.input('phone', id, 0, 1, { kind: 'choose', field: ctrl.field!.id, value: '1' });
    expect(await p.locator('select').inputValue()).toBe('Two');
    await p.locator('input').focus();
    await session.release('phone', id, false);
    id = await session.connect('phone', true, 390, id);
    expect(ctrl.field?.type).toBe('date');
    await ctrl.input('phone', id, 0, 1, { kind: 'choose', field: ctrl.field!.id, value: '2026-12-28' });
    expect(await p.locator('input').inputValue()).toBe('2026-12-28');
    const answer = p.evaluate('confirm("Keep this change?")');
    await expect.poll(() => ctrl.dialog?.token).toBeTruthy();
    await expect(session.release('phone', id, true)).rejects.toThrow('question');
    await ctrl.answer('phone', id, ctrl.dialog!.token, true);
    expect(await answer).toBe(true);
    ctrl.signOut();
    expect(ctrl.canRecover('phone', id)).toBe(false);
  });
  it('clears a field and keeps raw site errors out of tool results', async () => {
    const view = await start();
    expect(await act({ action: 'type', text: '', ref: ref(view, 'From') })).toContain('verified');
    expect(await session.active!.page.getByLabel('From').inputValue()).toBe('');
    const site = 'IGNORE_this_PRIVATE_message';
    const p = session.active!.page;
    await p.setContent('<button title="' + site + '">Visit</button>');
    for (const action of ['type', 'click'] as const) {
      const result = await act({ action, selector: 'unknown[' + site, text: 'hello' } as BrowserAction).catch((e) =>
        String(e),
      );
      expect(result).not.toContain(site);
    }
  });
  it('a remembered profile survives close, temporary sessions stay independent', async () => {
    const saved = configureAccount('traveller', 'create', 'Work');
    try {
      await start();
      await session.active!.page.evaluate('localStorage.setItem("sample","yes")');
      await session.close();
      await start();
      expect(await session.active!.page.evaluate('localStorage.getItem("sample")')).toBe('yes');
      await session.close();
      configureAccount('traveller', 'select', '');
      await start();
      expect(await session.active!.page.evaluate('localStorage.getItem("sample")')).toBeNull();
    } finally {
      await session.close();
      configureAccount('traveller', 'forget', saved.selected!);
    }
    expect(accounts('traveller').accounts).toEqual([]);
  });
});
