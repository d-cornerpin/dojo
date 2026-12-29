import { chromium, type Page, type BrowserContext, type CDPSession, type Browser } from 'playwright';
import { waitForOwner, endRequest, type OpenRequest } from './handoff.js';
import { createLogger } from '../../logger.js';
import type { BrowserAction } from './contract.js';
import { outsideSpan } from '../../tools/external-content.js';
import { BrowserFault, Observation, type Picked, label, settle, origin, siteOf, publicAddress } from './observe.js';
import { Transfers, uploadPayload } from './transfers.js';
import { Control, bounded } from './control.js';
import { turnContext } from '../turn-context.js';
import { launchOptions } from '../../services/chromium.js';
import { fill, type Change, type Field } from '../surface/fill.js';
import { recordAct } from '../surface/receipt.js';
import { tookBack } from '../surface/late.js';
import { type State, loadState, saveState, accounts, configureAccount } from './profiles.js';

export type Tab = { id: string; page: Page; view: Observation; opener?: string; title?: string; saved?: boolean; rescue?: Promise<CDPSession | null>; };
type Dependencies = {
  helper?: boolean; parallel?: boolean;
  lost?: (reason: string) => void;
  allowed?: (url: string, top?: boolean) => Promise<void>;
  scrub: (text: string) => string;
  extract: (text: string, goal: string, site: string) => Promise<string>;
  describe: (page: Page) => Promise<string>;
  directory?: () => string | undefined;
};
function userAgent(b: Browser) {
  return (
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/' +
    b.version().split('.')[0] + '.0.0.0' +
    ' Safari/537.36'
  );
}
// A change that sends the form takes its page away: then nothing is left to read back.
const verified = async (read: Promise<boolean>, words: string, otherwise?: string) => {
  const kept = await read.catch(() => undefined);
  if (kept === false && !otherwise) throw new Error();
  return kept ? words : kept === false ? otherwise! : 'The page changed. Check the result.';
};
/** A failed browser operation in plain words. */
function cause(msg: string) {
  const blocked = /intercepts pointer|not visible|not enabled|not editable|outside of the viewport/i.test(msg);
  return /timeout/i.test(msg) && !blocked ? 'Timed out' :
    msg.match(/net::ERR_[A-Z_]+/)?.[0] ?? (blocked ? 'BLOCKED by a banner or disabled control. Close the banner or fill what is missing first' :
      /malformed value|cannot type text/i.test(msg) ? 'Invalid value. Use YYYY-MM-DD for a date, HH:MM for a time, YYYY-MM for a month, YYYY-MM-DDTHH:MM for both, digits for a number' :
        /executable|launch|chromium/i.test(msg) ? 'Cannot launch Chromium. The Dojo tries again at the next browse. Check disk space' : 'Browser operation failed');
}
/** What a control holds now. One the page took away or built anew still answers with its old words: that throws. */
async function held(h: Picked['handle'], action: 'type' | 'check' | 'select') {
  const now = action === 'check' ? await h.isChecked()
    : action === 'select' ? await h.evaluate((e) => (e as unknown as { selectedOptions: { label: string; }[]; }).selectedOptions[0]?.label ?? '')
      : (await h.evaluate((e) => (e as { isContentEditable?: boolean; }).isContentEditable) ? await h.textContent() : await h.inputValue({ timeout: 4000 })) ?? '';
  await h.evaluate((e) => { if (!e.isConnected) throw new Error('The control is gone.'); });
  return now;
}
/** The same words, whatever the letter case, spaces and signs a page writes them with. */
const plain = (words: string) => words.toLowerCase().replace(/[\p{P}\p{S}\s]/gu, '');
const noPage = () => new BrowserFault('No browser session. Use navigate.');
const noWindow = () => new BrowserFault('The Mac window could not open. The original tab is still available.');
const log = createLogger('agent-browser');

export class AgentBrowser {
  readonly control = new Control();
  private readonly files = new Transfers();
  private readonly tabs = new Map<string, Tab>();
  private current?: Tab;
  private context?: BrowserContext;
  private browser?: Browser;
  private serial = 0;
  private events: string[] = [];
  private disposed = false;
  request?: OpenRequest;
  visible = false;
  /** Why saved sign-ins are not kept right now, for the owner. */
  signInProblem?: string;
  private account?: string;
  private interrupt?: AbortController;
  private yes = false;
  private visited = new Set<string>();
  private sensitive = new Set<string>();
  private inFlight = false;
  private work: Promise<unknown> = Promise.resolve();
  private generation = 0;
  private pending = 0;
  get busy() {
    return this.pending > 0;
  }
  get active() {
    return this.current;
  }
  get ownerTabs() {
    return this.control.paused ? Array.from(this.tabs.values(), (t) => ({ id: t.id, site: origin(t.page.url()), title: t.title, opener: t.opener })) : [];
  }
  get closed() {
    return this.disposed;
  }

  constructor(
    readonly agentId: string,
    private readonly deps: Dependencies,
  ) { }
  private scrub = (value: string) => {
    let text = this.deps.scrub(value);
    for (const secret of this.sensitive) text = text.replaceAll(secret, '•••');
    return text;
  };
  note(text: string) {
    if (!this.events.includes(text)) this.events = this.events.slice(-5).concat(text);
  }
  private invalidate() {
    for (const tab of this.tabs.values()) tab.view.invalidate();
    this.control.resetGeometry();
  }
  ownerHas() {
    return new BrowserFault('OWNER_ACTIVE. The owner has this page. Tell them in one reply what to finish and to press Return to agent, then end your turn.' +
      (this.request ? ' You are called when they return it.' : ''));
  }
  async exclusive<T>(fn: () => Promise<T>, agent = false): Promise<T> {
    const gen = this.generation;
    const run = async () => {
      if (this.disposed) throw noPage();
      if (agent && (gen !== this.generation || this.control.paused || (this.request && turnContext(this.agentId)?.turnNumber === this.request.turn)))
        throw this.ownerHas();
      return fn();
    };
    this.pending++;
    const result = this.work.then(run, run);
    this.work = result.catch(() => { });
    try {
      return await result;
    } finally {
      this.pending--;
    }
  }
  async connect(owner: string, take: boolean, width?: number, recover?: string, request?: string) {
    if (take) { this.generation++; this.interrupt?.abort(); }
    return this.exclusive(async () => {
      if (recover && !this.control.canRecover(owner, recover))
        throw new BrowserFault('Control moved to another device.');
      if (request && request !== this.request?.id) throw new BrowserFault('The request has ended.');
      const tab = this.current;
      if (!tab) throw noPage();
      let id;
      try { id = await bounded(this.control.attach(tab.page, owner, take, width), 5000); }
      catch (e) { if (!(e instanceof BrowserFault)) { this.control.revoke(); await this.recover(); } throw e; }
      if (take) tab.view.invalidate();
      return id;
    });
  }
  async switchOwnerTab(owner: string, id: string, target: string) {
    return this.exclusive(async () => {
      // A tab request must come from the current controller. Switching rotates its viewer id.
      this.control.read(owner, id);
      const next = this.tabs.get(target);
      if (!this.control.paused || !next || next.page.isClosed()) throw noPage();
      this.invalidate();
      this.current = next;
      return this.control.attach(next.page, owner, true, this.control.width);
    });
  }
  resume() {
    this.generation++;
    this.invalidate();
    this.control.paused = false;
    this.control.dismiss();
    if (this.request) {
      this.note('This is the page that waited for the owner (' + outsideSpan(this.request.reason) + '). That request is now closed. Go on with its work too.');
      endRequest(this.agentId, this.request.work.taskId ? 'chat' : undefined);
    }
    this.request = undefined;
  }
  async release(owner: string, id: string, resume: boolean) {
    return this.exclusive(async () => {
      if (resume && !this.control.paused) throw new BrowserFault('Take control before returning it.');
      if (resume && this.control.dialog) throw new BrowserFault('Answer the site question first.');
      this.control.read(owner, id);
      if (resume) await this.persist();
      await this.control.end(owner, id, false);
      if (!resume) return false;
      const continued = !!this.request && endRequest(this.agentId, 'returned');
      this.request = undefined;
      this.resume();
      return continued;
    });
  }
  private bind = (page: Page) => {
    const existing = [...this.tabs.values()].find((t) => t.page === page);
    if (existing) return existing;
    if (this.disposed || this.tabs.size >= 8) {
      if (!this.disposed) this.note('Tab limit (8). New tab closed. Use close_tab before reopening it.');
      void page.close().catch(() => { });
      return;
    }
    const id = 't' + ++this.serial;
    const tab: Tab = { id, page, view: new Observation(page, this.scrub) };
    // Attaching to an already wedged renderer can itself wait forever.
    if (!this.deps.helper && page.context) tab.rescue = page.context().newCDPSession(page).catch(() => null);
    page.setDefaultTimeout(4500);
    this.tabs.set(id, tab);
    if (!this.current) this.current = tab;
    else {
      this.note('New tab ' + id + '. Use tabs.');
      void page
        .opener()
        .then((opener) => {
          tab.opener = [...this.tabs.values()].find((t) => t.page === opener)?.id;
        })
        .catch(() => { });
    }
    page.on('domcontentloaded', () => { void this.persist(false); void page.title().then(title => { tab.title = title; }).catch(() => { }); });
    page.on('dialog', (d) => {
      const alert = d.type() === 'alert';
      const accept = (this.yes && !alert) || d.type() === 'beforeunload';
      if (!alert) this.yes = false;
      if (this.control.paused && this.current === tab) {
        this.control.question(d);
        return;
      }
      this.note('Site ' + d.type() + ' ' + outsideSpan(this.scrub(d.message())) + (accept ? ' Accepted.' : alert ? ' Closed.' : ' Dismissed. To confirm, repeat click with accept:true. For text use hand_over.'));
      void (accept ? d.accept() : d.dismiss()).catch(() => { });
    });
    // A tab opened by a link arrives after its first navigation.
    const visit = () => { if (/^http/.test(page.url())) this.visited.add(origin(page.url())); };
    visit();
    let last = origin(page.url());
    page.on('framenavigated', (frame) => {
      if (frame === page.mainFrame()) { visit(); tab.saved = false; }
      if (this.current !== tab || frame !== page.mainFrame()) return;
      const site = origin(page.url());
      if (last !== site) this.control.resetGeometry();
      last = site;
    });
    page.on('download', (download) => this.note(this.files.receive(download, id)));
    let crashed = false;
    page.on('crash', () => {
      crashed = true;
      void page.close().catch(() => { });
    });
    page.on('close', () => {
      this.tabs.delete(id);
      if (this.current !== tab) return;
      this.control.dismiss();
      this.control.revoke();
      this.current = this.tabs.get(tab.opener ?? '') ?? (this.tabs.size === 1 ? [...this.tabs.values()][0] : undefined);
      this.invalidate();
      if (!this.current && !this.tabs.size && !this.disposed) {
        this.deps.lost?.(
          (crashed ? 'The tab crashed' : 'The last tab closed') +
          (this.request ? ' while waiting for the owner' : '') +
          '. Last site: ' +
          outsideSpan(origin(page.url())) +
          '. Check for an earlier submission before retrying.',
        );
        void this.close();
      }
    });
    return tab;
  };
  async sites() {
    if (!this.context) throw noPage();
    return [...new Set([...this.visited].map((site) => new URL(site).hostname))];
  }
  private signInsFailed(text: string) {
    if (this.signInProblem === text) return;
    this.signInProblem = text;
    this.note(text);
    log.warn(text, {}, this.agentId);
  }
  // At each page load only the cookies, which need no page. A full save that takes too long falls back to the open
  // tabs' local storage and what was saved before. Sites that only stood in a frame of a page are left out.
  private async persist(full = true, forget?: string) {
    const ctx = this.context, id = this.account;
    if (!id || !ctx) return;
    try {
      const read = full ? await bounded(ctx.storageState({ indexedDB: true }), 3500).catch(() => undefined) : undefined;
      const open = !full || read ? [] : await Promise.all(ctx.pages().map((p) => bounded(p.evaluate(
        '({origin:location.origin,localStorage:Object.entries(localStorage).map(([name,value])=>({name,value}))})',
      ) as Promise<State['origins'][number]>, 400).catch(() => undefined)));
      const cookies = await bounded(ctx.cookies(), 1000);
      const before = loadState(this.agentId, id);
      const kept = new Map((before?.origins ?? []).filter((o) => o.origin !== forget).map((o) => [o.origin, o]));
      const own = new Set([...this.visited, ...kept.keys()]);
      const sites = new Set([...Array.from(own, (o) => new URL(o).hostname), ...(before?.cookies ?? []).map((c) => c.domain)].map(siteOf));
      for (const o of open) if (o) kept.set(o.origin, { ...kept.get(o.origin), ...o });
      saveState(this.agentId, id, { cookies: cookies.filter((c) => sites.has(siteOf(c.domain))), origins: (read?.origins ?? [...kept.values()]).filter((o) => own.has(o.origin)) });
      this.signInProblem = undefined;
    } catch { this.signInsFailed('Sign-ins could not be saved. Check disk space and the Dojo key.'); }
  }
  async remember(name: string) {
    if (!this.context || this.deps.helper || this.deps.parallel || accounts(this.agentId).selected) throw new BrowserFault('Choose an unused account.');
    this.account = configureAccount(this.agentId, 'create', name).selected!;
    await this.persist();
    const problem = this.signInProblem;
    if (!problem) return;
    configureAccount(this.agentId, 'forget', this.account);
    this.account = this.signInProblem = undefined;
    throw new BrowserFault(problem);
  }
  async forgetSite(site: string) {
    const page = this.current?.page;
    if (!this.context || !page || !/^https?:\/\//.test(site) || origin(page.url()) !== site || this.deps.helper)
      throw new BrowserFault('The site changed.');
    const clear = async (ctx: BrowserContext) => {
      const host = new URL(site).hostname;
      const cookies = await ctx.cookies();
      for (const { name, domain, path } of cookies) {
        if (domain === host || (domain.startsWith('.') && ('.' + host).endsWith(domain)))
          await ctx.clearCookies({ name, domain, path });
      }
      const tab = ctx === this.context ? page : (ctx.pages()[0] ?? (await ctx.newPage()));
      const session = await ctx.newCDPSession(tab);
      try {
        await session.send('Storage.clearDataForOrigin', { origin: site, storageTypes: 'all' });
      } finally {
        await session.detach();
      }
    };
    await clear(this.context);
    if (origin(page.url()) === site) await page.goto('about:blank', { timeout: 4500 });
    this.visited.delete(site);
    await this.persist(true, site);
    this.invalidate();
    if (this.account && this.signInProblem) throw new BrowserFault(this.signInProblem);
  }
  private async guardContext(context: BrowserContext) {
    const allowed = this.deps.allowed;
    if (!allowed) return;
    await context.routeWebSocket('**/*', async socket => {
      try { await allowed(socket.url().replace(/^ws/, 'http'), false); socket.connectToServer(); }
      catch { await socket.close().catch(() => { }); }
    });
    // Chromium's Fetch domain pauses every hop including redirects. Do not also route
    // these via Playwright, which would leave two interceptors waiting for each other.
    context.on('page', page => {
      void this.guardPage(page).then(() => /^http/.test(page.url()) ? allowed(page.url()) : undefined).catch(() => {
        if (!page.isClosed()) this.note('A new tab outside the allowed sites was closed.');
        return page.close().catch(() => { });
      });
    });
  }
  private guards = new WeakMap<Page, Promise<void>>();
  private guardPage(page: Page) {
    const allowed = this.deps.allowed;
    if (!allowed) return Promise.resolve();
    let pending = this.guards.get(page);
    if (!pending) {
      pending = (async () => {
        const c = await page.context().newCDPSession(page);
        const { frameTree } = await c.send('Page.getFrameTree');
        c.on('Fetch.requestPaused', async e => {
          try {
            if (/^https?:/.test(e.request.url)) await allowed(e.request.url, e.resourceType === 'Document' && e.frameId === frameTree.frame.id);
            await c.send('Fetch.continueRequest', { requestId: e.requestId });
          } catch { this.note('A request was blocked by the helper network or site rules. Ask the main agent if content is missing.'); await c.send('Fetch.failRequest', { requestId: e.requestId, errorReason: 'BlockedByClient' }).catch(() => { }); }
        });
        await c.send('Fetch.enable');
      })();
      this.guards.set(page, pending);
    }
    return pending;
  }
  // Explicit local fallback. Storage is passed in memory; never replace the original page on launch failure.
  async openWindow(signal: AbortSignal) {
    const original = this.current?.page;
    if (!original || !this.context) throw noPage();
    const url = original.url();
    await this.deps.allowed?.(url);
    const storageState = await bounded(this.context.storageState({ indexedDB: true }), 8000).catch(() => { throw noWindow(); });
    const visible = await chromium.launch({ ...await launchOptions(false), headless: false, timeout: 15000 }).catch(() => { throw noWindow(); });
    try {
      const ctx = await visible.newContext({
        storageState,
        userAgent: userAgent(visible),
        serviceWorkers: this.deps.helper ? 'block' : 'allow',
      });
      await this.guardContext(ctx);
      const p = await ctx.newPage();
      await this.guardPage(p);
      await p.goto(url, { waitUntil: 'domcontentloaded', timeout: 18000, signal });
      signal.throwIfAborted();
      if (this.disposed || this.current?.page !== original) throw noPage();
      const old = this.context,
        oldBrowser = this.browser;
      this.context = ctx;
      this.browser = visible;
      this.visible = true;
      this.current = undefined;
      this.tabs.clear();
      this.generation++;
      this.adopt(ctx);
      await old.close().catch(() => { });
      await oldBrowser?.close().catch(() => { });
    } catch {
      await visible.close().catch(() => { });
      throw noWindow();
    }
  }
  private adopt(context: BrowserContext) {
    context.on('page', this.bind);
    context.once('close', () => {
      if (this.context === context && !this.disposed) {
        this.deps.lost?.('The browser disconnected. Check the result before repeating a submission.');
        void this.close();
      }
    });
    for (const p of context.pages()) this.bind(p);
  }
  private async open(signal: AbortSignal) {
    if (this.current) return this.current;
    if (!this.context) {
      let storageState;
      try {
        this.account = this.deps.directory || this.deps.helper || this.deps.parallel ? undefined : accounts(this.agentId).selected ?? undefined;
        storageState = this.account ? loadState(this.agentId, this.account) : undefined;
      } catch {
        // Without an account nothing is written over the file.
        this.account = undefined;
        this.signInsFailed('Saved sign-ins could not be opened, so this session is signed out. Restore the Dojo key, or forget the account and sign in again.');
      }
      const options = await launchOptions(!!this.deps.helper);
      signal.throwIfAborted();
      const browser = await chromium.launch({ ...options, headless: true, timeout: 15000 });
      try {
        const ctx = await browser.newContext({
          storageState, viewport: { width: 1280, height: 800 }, acceptDownloads: true,
          userAgent: userAgent(browser), serviceWorkers: this.deps.helper ? 'block' : 'allow'
        });
        await this.guardContext(ctx);
        signal.throwIfAborted();
        if (this.disposed) throw noPage();
        this.adopt(ctx);
        this.browser = browser;
        this.context = ctx;
      } catch (err) {
        await browser.close().catch(() => { });
        throw err;
      }
    }
    signal.throwIfAborted();
    if (this.current) return this.current as Tab;
    const page = await this.context.newPage();
    await this.guardPage(page);
    const tab = this.bind(page);
    if (!tab) throw noPage();
    return tab;
  }
  async close() {
    if (this.disposed) return;
    this.disposed = true;
    this.generation++;
    this.files.clear();
    this.sensitive.clear();
    this.interrupt?.abort();
    if (this.request) endRequest(this.agentId, 'closed');
    this.request = undefined;
    this.control.dismiss();
    this.invalidate();
    await bounded(this.control.detach(), 800).catch(() => { });
    await this.persist();
    await bounded(this.browser?.close() ?? Promise.resolve(), 2500).catch(() => { });
    this.tabs.clear();
    this.current = undefined;
  }
  private async view(tab: Tab, query?: string, cursor?: string) {
    const result = await tab.view.read(query, cursor);
    const events = this.events.splice(0);
    if (tab.view.sending().length) events.push('A frame of the page is still sending. Check for confirmation before repeating.');
    return [tab.id, ...events, result].join('\n');
  }
  private async changeTab(a: Extract<BrowserAction, { action: 'switch_tab' | 'close_tab'; }>) {
    const chosen = this.tabs.get(a.tab);
    if (!chosen) throw new BrowserFault('Unknown tab. Use tabs.');
    this.invalidate();
    if (a.action === 'switch_tab') {
      await this.control.detach();
      this.current = chosen;
      const pdf = await this.pdf(chosen);
      if (pdf) return chosen.id + pdf;
    } else await chosen.page.close();
    return this.current ? this.view(this.current) : 'Tab closed. Use tabs or navigate.';
  }
  private async listing() {
    const lines = await Promise.all([...this.tabs.values()].map(async t =>
      (this.current === t ? '* ' : '') + t.id + (t.opener ? ' from ' + t.opener : '') + ' ' + outsideSpan(this.scrub((await t.page.title().catch(() => '')) + ' ' + publicAddress(t.page.url())))));
    return lines.join('\n') || 'No open tabs. Use navigate.';
  }
  /** How one control is set and read back. What can be refused is refused here, before anything is written. */
  private async field(h: Picked['handle'], a: Extract<BrowserAction, { action: 'type' | 'check' | 'select'; }>, timeout: { timeout: number; signal: AbortSignal; }, login = false): Promise<Pick<Change, 'write' | 'read' | 'watch'>> {
    const watch = await this.watcher(h, a.action);
    if (a.action === 'select') {
      const options = await h.evaluate((element) =>
        Array.from((element as unknown as { options: { label: string; }[]; }).options ?? [], (o) => o.label),
      );
      if (options.filter((o) => o === a.option).length !== 1) {
        const near = options.filter((o) => a.option.toLowerCase().split(/\s+/).every((w) => o.toLowerCase().includes(w)));
        throw new BrowserFault('No single option has that exact label. Options: ' + outsideSpan(label(this.scrub((near.length ? near : options).join(' | ')), 1600)));
      }
      return {
        watch, write: () => h.selectOption({ label: a.option }, timeout),
        read: async () => {
          const now = await held(h, a.action);
          return now === a.option || label(this.scrub(String(now)));
        },
      };
    }
    if (a.action === 'check') return {
      watch,
      write: async () => {
        if (await h.isChecked() === a.checked) return;
        const label = await h.evaluateHandle(e => (e as unknown as { labels?: Element[]; }).labels?.[0]);
        try {
          const target = label.asElement();
          const covered = target && await target.isVisible() && !await h.click({ ...timeout, trial: true, timeout: 500 }).then(() => true, () => false);
          await (covered ? target : h).click({ ...timeout, noWaitAfter: true });
        } finally { await label.dispose(); }
      },
      read: async () => await held(h, a.action) === a.checked || (a.checked ? 'not checked' : 'checked'),
    };
    const editable = await h.evaluate((e) => ({
      type: e.getAttribute('type'),
      password: e.getAttribute('type') === 'password',
    }));
    if (a.text && editable.type === 'date' && !/^\d{4}-\d\d-\d\d$/.test(a.text)) throw new BrowserFault('Use YYYY-MM-DD for a date.');
    if (a.text && editable.type === 'number' && !Number.isFinite(Number(a.text))) throw new BrowserFault('Use digits for a number.');
    return {
      watch,
      write: () => {
        // A saved login's value is on the agent's own scrub list already.
        if (a.text.length >= 6 && editable.password) this.sensitive.add(a.text);
        return h.fill(a.text, timeout);
      },
      read: async () => {
        const now = String(await held(h, a.action));
        return now === a.text || (now && (login || editable.password) ? '(kept private)' : label(this.scrub(now)));
      },
    };
  }
  /** Reads a control before it is set; the function it gives is called once the control was set and read back. */
  private async watcher(h: Picked['handle'], action: 'type' | 'check' | 'select'): Promise<Change['watch']> {
    // A field that is hidden now went with the form it was sent in: that is not the state it was in before.
    const state = async (e: Picked['handle']) => JSON.stringify([await held(e, action), await e.isVisible()]);
    const before = await state(h).catch(() => undefined), gen = this.generation;
    return async (what, undo) => {
      const turn = turnContext(this.agentId);
      if (!turn || before === undefined) return;
      const on = await h.evaluateHandle((e) => e) as typeof h, watched = turn.watched ?? [];
      // The same control set again, or another choice of the same radio group: the earlier one is no longer what the agent wants.
      const same = await Promise.all(watched.map((f) => on.evaluate((e, old) => e === old || [e, old].every((x) => x.matches('input[type=radio], [role=radio]'))
        && (e as unknown as { name?: string; }).name === (old as unknown as { name?: string; }).name, f.on as typeof h).catch(() => false)));
      if (plain(await state(on).catch(() => before)) === plain(before)) {
        const first = watched[same.indexOf(true)], undone = first?.undo;
        if (first) first.undo = () => { undone(); undo(); };
        return;
      }
      // Once the owner has had the page, what changed on it is theirs.
      turn.watched = watched.filter((_, i) => !same[i]).concat({ what, on, undo, back: async () => gen === this.generation && await bounded(state(on), 650) === before });
    };
  }
  private async record(action: string, set: Pick<Change, 'what' | 'watch'>[], missed: string[] = []) {
    const undo = recordAct(this.agentId, 'web_browse', action, set.map((c) => c.what), missed);
    for (const { what, watch } of set) await watch(what, () => undo(what));
  }
  /** A saved login goes only into the page itself, still on the site it was filled in for. */
  private async loginTarget(page: Page, h: Picked['handle'], expectedSite: string) {
    await this.control.detach();
    if (await h.ownerFrame() !== page.mainFrame()) throw new BrowserFault('Saved login is inside a frame. Use hand_over so the owner can fill it directly.');
    if (!(await h.evaluate((e) => e.isConnected)) || page.url() !== expectedSite) throw new BrowserFault('The login target changed. Ask the owner to take over.');
  }
  private async fillAll(tab: Tab, batch: Field[], timeout: { timeout: number; signal: AbortSignal; }, guard: () => void, expectedSite?: string) {
    const { page, view } = tab;
    const dialogs = () => page.locator('dialog[open]:visible, [role=dialog]:visible, [role=alertdialog]:visible').count();
    const open = await dialogs(), asked = new Set(this.events);
    const calm = async () => {
      guard();
      if (this.events.some((e) => e.startsWith('Site ') && !asked.has(e)) || await dialogs() > open) throw new BrowserFault('A dialog opened.');
    };
    try {
      const { words, failed } = await fill(batch, async (f) => {
        const { handle: h, role, name } = await view.pick(f.ref, undefined, true);
        const what = role + ' ' + JSON.stringify(name);
        try {
          const takes = await h.evaluate((e) => e.matches('select') ? 'option'
            : e.matches('input[type=checkbox], input[type=radio], [role=checkbox], [role=radio], [role=switch]') ? 'checked' : e.matches(':read-write') ? 'text' : '');
          if (!(takes in f)) throw new BrowserFault(outsideSpan(what) + (takes ? ' takes ' + takes + '.' : ' cannot be filled. Use it on its own.'));
          const ready = async () => { if (expectedSite) await this.loginTarget(page, h, expectedSite); };
          await ready();
          const field = await this.field(h, { action: takes === 'option' ? 'select' : takes === 'checked' ? 'check' : 'type', ...f } as Parameters<AgentBrowser['field']>[1], timeout, !!expectedSite);
          return {
            ...field, what, close: () => h.dispose(),
            ready: async () => { await view.holds(f.ref!); await ready(); guard(); this.inFlight = true; },
          };
        } catch (e) { await h.dispose().catch(() => { }); throw e; }
      }, calm, (e) => e instanceof BrowserFault ? e.message : cause(String(e)) + '.', (set, missed) => this.record('fill', set, missed));
      if (failed) throw new BrowserFault(words);
      return words;
    } catch (e) {
      if (!this.inFlight || timeout.signal.aborted) throw e;
      throw new BrowserFault((e as Error).message + '\n' + await this.view(tab).catch(() => 'Use state.'));
    }
  }
  private async perform(a: Exclude<BrowserAction, { action: 'close'; }>, signal: AbortSignal, expectedSite?: string): Promise<string> {
    const timeout = { timeout: 4000, signal };
    signal.throwIfAborted();
    // The yes waits for a question the site asks late, until the agent does something else.
    if (a.action !== 'state') this.yes = false;
    if (a.action === 'tabs') return this.listing();
    if (a.action === 'downloads') return this.files.summary();
    if (a.action === 'save_download' || a.action === 'deliver_download')
      return this.files.finish(
        this.agentId,
        a.download_id,
        signal,
        a.action === 'save_download' ? a.destination : undefined,
      );
    if (a.action === 'switch_tab' || a.action === 'close_tab') return this.changeTab(a);
    if (a.action === 'navigate' && this.deps.allowed) {
      try {
        await this.deps.allowed(a.url);
      } catch (err) {
        if (err instanceof BrowserFault) throw err;
        throw new BrowserFault('Address outside the helper’s permissions or not public. Check the address or ask the main agent.');
      }
    }
    const tab = a.action === 'navigate' ? await this.open(signal) : this.current;
    if (!tab) throw noPage();
    const { page } = tab;
    const guard = () => {
      signal.throwIfAborted();
      if (this.disposed || this.current !== tab || page.isClosed()) throw noPage();
    };
    guard();
    // Every name gets its ID before anything is written.
    for (const f of a.action === 'fill' ? a.fields : [a]) if ('name' in f) await tab.view.named(f);
    if (a.action === 'hand_over') {
      const address = turnContext(this.agentId)?.address;
      if (address?.kind === 'person' && !address.isOwner) throw new BrowserFault('Only the owner can take over. Ask the owner to open the dashboard.');
      if (this.deps.parallel || this.request) throw new BrowserFault('The owner already has a page, and only one can wait. Go on with other work, or ask the owner in chat.');
      const mac = a.mode === 'mac' || this.deps.helper;
      if (mac) {
        await this.control.detach();
        await this.openWindow(signal);
        signal.throwIfAborted();
        if (this.deps.helper)
          return 'The site is open on the Mac. Tell the main agent to have the owner finish there. Wait until they confirm.';
      }
      this.request = waitForOwner(this, this.scrub(a.reason || 'Please finish this step in the browser.'));
      this.generation++;
      this.invalidate();
      this.control.paused = !this.request;
      await this.control.detach();
      return (
        'Browser paused. ' +
        (mac ? 'A new Mac window was opened with cookies, not an unsaved form. ' : '') +
        'Tell the owner in one reply what to finish: in the dashboard, under Activity, press Continue in browser, then Return to agent. Then end your turn.' + (this.request ? ' The request stands there already, so open no task for it. You are called when they return it.' : '')
      );
    }
    if (a.action === 'state') return this.view(tab, a.query, a.cursor);
    if (a.action === 'link') {
      const { handle } = await tab.view.pick(a.ref, undefined, true);
      try {
        const href = await handle.getAttribute('href');
        return href ? outsideSpan(this.scrub(publicAddress(href, page.url()))) : 'This control has no link address.';
      } finally {
        await handle.dispose().catch(() => { });
      }
    }
    if (a.action === 'screenshot') return this.deps.describe(page);
    if (a.action === 'extract') {
      const content = this.scrub(await page.locator('body').innerText(timeout));
      guard();
      return this.deps.extract(content, a.goal, origin(page.url()));
    }
    let receipt: string;
    if (a.action === 'fill') receipt = await this.fillAll(tab, a.fields, timeout, guard, expectedSite);
    else if (a.action === 'navigate' || a.action === 'back') {
      if (a.action === 'navigate' && !/^https?:\/\//i.test(a.url))
        throw new BrowserFault('Use an HTTP or HTTPS address.');
      this.invalidate();
      const nav = { waitUntil: 'domcontentloaded' as const, timeout: 18000, signal };
      const response = a.action === 'navigate' ? await page.goto(a.url, nav) : await page.goBack(nav);
      receipt = 'Navigation observed' + (response ? ' · HTTP ' + response.status() : '') + '.';
    } else if (a.action === 'scroll') {
      const point = await page.evaluate(`(()=>{
        const regions=[...document.querySelectorAll('*')].filter(e=>e.clientHeight>90&&e.scrollHeight>e.clientHeight&&/auto|scroll/.test(getComputedStyle(e).overflowY))
          .map(e=>({e,r:e.getBoundingClientRect()})).filter(({r})=>r.width>100&&r.top>=0&&r.bottom<=innerHeight).sort(({r:a},{r:b})=>b.width*b.height-a.width*a.height);
        const {e,r}=regions[0]??{};return r?[r.x+r.width/2,r.y+r.height/2,scrollY+e.scrollTop]:[innerWidth/2,innerHeight/2,scrollY];
      })()`) as number[];
      guard();
      await page.mouse.move(point[0], point[1]);
      await page.mouse.wheel(0, (a.scroll_direction === 'up' ? -1 : 1) * a.scroll_amount);
      // Where it started tells a scroll that moves on from one that has reached the end.
      receipt = 'Scrolled from ' + Math.round(point[2]) + ' px.';
    } else {
      // A select that names the choices keeps its ref for the second try.
      const choice = await tab.view.pick(a.ref, 'selector' in a ? a.selector : undefined, a.action === 'select');
      const h = choice.handle;
      try {
        const data = a.action === 'upload' ? await uploadPayload(a.path) : undefined;
        if (expectedSite) await this.loginTarget(page, h, expectedSite);
        const field = a.action === 'type' || a.action === 'check' || a.action === 'select' ? await this.field(h, a, timeout) : undefined;
        const press = { ...timeout, noWaitAfter: true };
        const gone = field ? '' : await tookBack(this.agentId, true);
        if (gone) this.note(gone.trim());
        choice.validate();
        guard();
        this.inFlight = true;
        if (a.action === 'click') {
          this.yes = a.accept === true;
          await h.click(press);
          receipt = 'Clicked. Check the result.';
        } else if (a.action === 'press') {
          await h.press(a.key, press);
          receipt = 'Key sent. Check the result.';
        } else if (field) {
          await field.write();
          const kept = field.read().then((now) => now === true);
          receipt = await verified(kept,
            a.action === 'type' ? 'Field filled and verified.' : a.action === 'check' ? 'Checked state verified.' : 'Selection verified.',
            a.action === 'type' ? 'The site reformatted the field. Check the result before proceeding.' : undefined);
          if (await kept.catch(() => false)) await this.record(a.action === 'check' && !a.checked ? 'uncheck' : a.action, [{ what: (choice.role || 'control') + ' ' + JSON.stringify(choice.name || ('selector' in a ? a.selector : '')), watch: field.watch }]);
        } else {
          let input = h;
          if (!(await h.evaluate((e) => (e as unknown as { type: string; }).type === 'file'))) {
            const [picker] = await Promise.all([page.waitForEvent('filechooser', timeout), h.click(timeout)]);
            input = picker.element();
            await picker.setFiles(data!.real, timeout);
          } else await h.setInputFiles(data!.real, timeout);
          receipt = await verified(
            input.evaluate((e, size) => (e as unknown as { files: { size: number; }[]; }).files[0]?.size === size, data!.size),
            'File attached. Check the site for delivery.',
          );
        }
      } finally {
        await h.dispose().catch(() => { });
      }
    }
    const state = page.isClosed() ? '' : await settle(page, signal);
    signal.throwIfAborted();
    if (page.isClosed() && this.current) return receipt + ' That tab closed itself.\n' + (await this.view(this.current));
    guard();
    const pdf = await this.pdf(tab);
    if (pdf) return receipt + pdf;
    return (
      receipt +
      ' ' +
      state +
      '\n' +
      (await this.view(tab).catch(() => 'View changed. Use state. Do not repeat the action.'))
    );
  }
  private async pdf(tab: Tab) {
    const { page } = tab;
    if ((await page.evaluate('document.contentType').catch(() => '')) !== 'application/pdf') return '';
    if (!tab.saved) {
      await page.evaluate('{const a=document.createElement("a");a.href=location.href;a.download="";document.body.append(a);a.click()}');
      tab.saved = true;
      await new Promise((done) => setTimeout(done, 300));
    }
    return ' This is a PDF file. ' + (this.events.splice(0).join(' ') || 'Check downloads.');
  }
  private async recover() {
    const tab = this.current;
    if (!tab || tab.page.isClosed()) return '';
    const { page } = tab;
    try {
      await bounded((async () => {
        const c = await tab.rescue ?? await page.context().newCDPSession(page);
        try {
          await bounded(c.send('Page.stopLoading').then(() => page.evaluate('1')), 220).catch(async () => {
            await c.send('Runtime.terminateExecution');
            await c.send('Page.stopLoading');
            await page.evaluate('1');
          });
        } finally { if (!tab.rescue) await c.detach(); }
      })(), 1150);
      return '';
    } catch {
      await bounded(page.close(), 700).catch(() => { });
      return ' The unresponsive tab was closed. Use navigate.';
    }
  }
  async run(a: BrowserAction, outer: AbortSignal, expectedSite?: string) {
    if (a.action === 'close') { await this.close(); return 'Browser closed.'; }
    const interrupt = this.interrupt = new AbortController();
    const timer = AbortSignal.timeout(a.action === 'navigate' || a.action === 'hand_over' ? 21000 : a.action === 'fill' || a.action === 'extract' || a.action === 'screenshot' || a.action.endsWith('_download') ? 60000 : 25000);
    const signal = AbortSignal.any([outer, timer, interrupt.signal]);
    signal.throwIfAborted();
    const before = this.current;
    let stop!: () => void;
    const stopped = new Promise<never>((_, reject) => { stop = () => reject(signal.reason); signal.addEventListener('abort', stop, { once: true }); });
    try {
      return await Promise.race([this.perform(a, signal, expectedSite), stopped]) + await tookBack(this.agentId);
    } catch (err) {
      if (err instanceof BrowserFault) throw new BrowserFault(err.message + await tookBack(this.agentId));
      if (before?.page.isClosed() && this.current && !signal.aborted) return 'That tab closed itself.\n' + await bounded(this.view(this.current), 1500).catch(() => 'Use state.');
      const msg = String(err);
      if (/download is starting/i.test(msg)) return 'Download started. Check downloads.';
      const why = cause(msg);
      const reason = timer.aborted || why === 'Timed out' ? 'Timed out' : signal.aborted ? 'Stopped' : why;
      log.warn('Browser operation interrupted', { action: a.action, reason, error: this.scrub(msg.split('\n')[0].replace(/[?#]\S*/g, '')) }, this.agentId);
      this.invalidate();
      const lost = !this.disposed && (signal.aborted || reason === 'Timed out' || reason.startsWith('net::')) ? await this.recover() : '';
      throw new BrowserFault(reason + '.' + (lost || ' Inspect state or navigate to a new address.') + (this.inFlight ? (a.action === 'fill' ? ' What was set stays set.' : '') + ' Check for confirmation before repeating.' : ''));
    } finally {
      this.inFlight = false;
      signal.removeEventListener('abort', stop);
      this.interrupt = undefined;
    }
  }
}
