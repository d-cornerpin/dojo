import { randomInt } from 'node:crypto';
import type { Page, Frame, ElementHandle, Request } from 'playwright';
import { outsideSpan } from '../../tools/external-content.js';

export class BrowserFault extends Error { }
export function origin(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return 'unavailable';
  }
}
/** The site a host belongs to: its name and ending, where an ending such as co.uk counts as one. */
export const siteOf = (host: string) => /^[\d.]+$/.test(host) ? host : host.match(/[^.]+\.(?:(?:com?|org|net|gov|edu|ac|or|ne)\.[a-z]{2}|[^.]+)$/)?.[0] ?? host;
// Retain usable paths, query strings and routes. Mark an omitted credential.
export function publicAddress(raw: string, base?: string) {
  try {
    const u = new URL(raw, base);
    if (!['http:', 'https:'].includes(u.protocol)) return 'unavailable';
    const before = u.href;
    u.username = '';
    u.password = '';
    for (const [k] of [...u.searchParams])
      if (/^(?:access_token|id_token|refresh_token|token|sig|signature|x-amz-\w+|samlresponse|assertion|password|otp|session_?id|jwt|auth|api_?key)$/i.test(k)) u.searchParams.delete(k);
    if (u.hash.includes('=')) {
      const sensitive = /^(?:access_token|id_token|refresh_token|token|password|otp|auth|api_?key)$/i;
      u.hash = u.hash.slice(1).split('&').filter(s => !sensitive.test(s.split('=')[0])).join('&');
    }
    return u.href + (before === u.href ? '' : ' [private parts removed]');
  } catch {
    return 'unavailable';
  }
}
export const label = (v: unknown, max = 160) => {
  if (typeof v !== 'string') return '';
  const s = v.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069\s]+/gu, ' ').trim();
  return s.length > max ? s.slice(0, max) + '… (cut, use extract)' : s;
};
const interactive = new Set(
  'button link searchbox textbox checkbox radio combobox switch listbox option tab menuitem menuitemradio menuitemcheckbox spinbutton slider treeitem'.split(
    ' ',
  ),
);
const prose = new Set(
  'paragraph heading cell rowheader columnheader caption status alert blockquote code time'.split(' '),
);
const groups = new Set('row listitem dialog group region form iframe article alertdialog'.split(' '));
const fields = new Set('textbox searchbox spinbutton combobox'.split(' '));
type Row = { text: string; key: string; role: string; name: string; ref?: string; disabled: boolean; urgent: boolean; near?: string; listed?: boolean; };
type Tree = Record<string, unknown>;
const asNode = (n: unknown): Tree => (n && typeof n === 'object' ? (n as Tree) : {});
const kids = (n: Tree) => (Array.isArray(n.children) ? n.children : []);
const wordsIn = (n: Tree): string => fields.has(String(n.role)) ? label(n.name) : label([n.name ?? n.text, ...kids(n).map((c) => (typeof c === 'string' ? c : wordsIn(asNode(c))))].filter(Boolean).join(' '));
const holdsControl = (n: Tree): boolean => kids(n).map(asNode).some((c) => interactive.has(String(c.role)) || holdsControl(c));
function rows(tree: unknown, scrub: (s: string) => string): Row[] {
  if (!Array.isArray(tree)) throw new BrowserFault('Page structure unavailable. Use extract with a goal.');
  const out: Row[] = [];
  const addText = (v: unknown, urgent = false) => {
    const text = label(typeof v === 'string' ? scrub(v) : '', 1600);
    if (text)
      out.push({ text, key: text, role: 'text', name: '', disabled: false, urgent });
  };
  let count = 0;
  let heading = '';
  const visit = (v: unknown, scope: string[], depth: number, modal: boolean, listed: boolean) => {
    if (++count > 16000 || depth > 60) return;
    if (typeof v === 'string') {
      addText(v, modal);
      return;
    }
    const n = asNode(v);
    const role = String(n.role ?? '');
    // A named box with nothing inside is the line that folds a section open.
    const clickable = !interactive.has(role) && (n.cursor === 'pointer' || (role === 'generic' && !!n.name && !n.text && !kids(n).length));
    const raw = typeof n.name === 'string' && n.name ? n.name : clickable || (interactive.has(role) && !fields.has(role)) ? wordsIn(n) : '';
    if (role === 'heading') heading = raw || label(n.text);
    const name = label(scrub(raw));
    const urgent = modal || ['dialog', 'alertdialog', 'alert', 'status'].includes(role);
    const children = Array.isArray(n.children) ? n.children : [];
    const ref = typeof n.ref === 'string' ? n.ref : undefined;
    const isAction = !!ref && (interactive.has(role) || (clickable && !holdsControl(n)));
    if (isAction) {
      const flags = ['disabled', 'checked', 'expanded', 'selected', 'pressed', 'invalid']
        .filter((k) => typeof n[k] === 'boolean')
        .map((k) => k + '=' + String(n[k]));
      const options =
        role === 'combobox'
          ? children
            .map(asNode)
            .filter((o) => o.role === 'option')
            .map((o) => label(scrub(String(o.name ?? '')), 44))
          : [];
      // Keep raw values and exact identity private. Never serialize a subtree or walk editable children.
      const key = JSON.stringify([ref, role, raw, n.url, n.href]);
      const group = (scope.length ? scope : heading ? [heading] : [])
        .map((s) => label(scrub(s), 64))
        .slice(-2)
        .join(' / ');
      const hint =
        role === 'checkbox' || role === 'radio'
          ? 'use check with checked'
          : role === 'combobox' && options.length
            ? 'use select with option'
            : role === 'combobox' ? 'click to open'
              : fields.has(role)
                ? 'use type with text'
                : '';
      const text = [
        group && group + ' >',
        clickable ? 'clickable' : role,
        JSON.stringify(name),
        ...flags,
        fields.has(role) && !options.length ? (n.value || n.text ? 'filled' : 'empty') : '',
        ...children.map(asNode).filter(o => o.role === 'option' && o.selected).map(o => 'selected ' + label(scrub(String(o.name ?? '')))),
        hint,
        options.length ? options.slice(0, 5).join(' | ') + (options.length > 5 ? ' +' + (options.length - 5) : '') : '',
      ]
        .filter(Boolean)
        .join(' ');
      out.push({ near: scrub((scope.length ? scope : [heading]).join(' ')), listed, ref, key, text, role, name, disabled: n.disabled === true, urgent });
      if (clickable || fields.has(role) || ['button', 'link', 'option'].includes(role)) return;
    } else if (raw && role !== 'generic') addText(['checkbox', 'radio', 'switch'].includes(role) ? role + ' ' + JSON.stringify(raw) + ' no ref, click its label with selector' : raw, urgent);
    if (fields.has(role)) return;
    if (!isAction && !fields.has(role) && role !== 'option' && n.text !== raw) addText(n.text, urgent);
    // A changed amount alongside an otherwise identical action must invalidate that action.
    const nearby = role === 'listitem' ? wordsIn(n) : groups.has(role)
      ? children
        .map(asNode)
        .filter((c) => prose.has(String(c.role)))
        .map((c) => c.text || c.name)
        .filter((s): s is string => typeof s === 'string' && !!s)
        .join(' ')
      : '';
    const next = groups.has(role) ? [...scope, [raw, nearby].filter(Boolean).join(' ') || role] : scope;
    for (const c of children) visit(c, next, depth + 1, urgent, listed || role === 'listitem' || role === 'row');
  };
  for (const n of tree) visit(n, [], 0, false, false);
  // A ref stays bound to its native element. The visible ordinal also becomes part of the stale check.
  const byText = new Map<string, Row[]>();
  for (const row of out)
    if (row.ref) {
      const same = byText.get(row.text) ?? [];
      same.push(row);
      byText.set(row.text, same);
    }
  for (const same of byText.values())
    if (same.length > 1)
      same.forEach((row, i) => {
        const suffix = ' (item ' + (i + 1) + ' of ' + same.length + ')';
        row.text += suffix;
      });
  return out.filter((r, i) => r.role !== 'text' || (r.text !== out[i - 1]?.name && r.text !== out[i + 1]?.name));
}

let serial = randomInt(10000, 900000);
const stale = () => new BrowserFault('STALE. Page or target changed. Use state and choose again. If it keeps changing, use a selector such as text=Buy now.');
export type Picked = { handle: ElementHandle; role: string; name: string; validate: () => void; };
export class Observation {
  private generation = 0;
  private shown = new Map<string, Row>();
  private continuation?: { id: string; query: string; offset: number; rotation: number; };
  private prior = new Set<string>();
  private warned = new Set<string>();
  private reloaded = new Set<Frame>();
  private loading = new Map<Frame, Request>();
  constructor(
    readonly page: Page,
    readonly scrub: (s: string) => string,
  ) {
    // A new document retires the controls of its own frame. An address that moves inside the same document retires none.
    const loading = this.loading;
    page.on('request', (r) => { if (r.isNavigationRequest()) loading.set(r.frame(), r); });
    page.on('framenavigated', (f) => {
      if (!loading.delete(f) && /^https?:/.test(f.url())) return;
      if (f === page.mainFrame()) this.invalidate();
      else this.reloaded.add(f);
    });
    page.on('close', this.invalidate);
  }
  /** The frames that sent a form and have no answer yet. */
  sending = () => [...this.loading].filter(([, r]) => r.method() === 'POST' && !r.failure() && r.timing().responseStart < 0).map(([f]) => f);
  private async isSending(ref: string) {
    const frames = this.sending();
    const h = frames.length ? await this.page.getByRef(ref).elementHandle({ timeout: 500 }).catch(() => null) : null;
    const frame = await h?.ownerFrame();
    await h?.dispose();
    return !!frame && frames.includes(frame);
  }
  invalidate = () => {
    this.generation++;
    this.shown.clear();
    this.continuation = undefined;
  };
  private async capture() {
    return rows(await this.page.ariaSnapshotJSON({ mode: 'ai', timeout: 3500, depth: 60 }), this.scrub);
  }
  async read(query = '', cursor?: string): Promise<string> {
    const saved = this.continuation;
    this.invalidate();
    this.reloaded.clear();
    const gen = this.generation;
    const all = await this.capture();
    if (this.generation !== gen) throw stale();
    if (cursor && saved?.id !== cursor) throw stale();
    const term = (cursor ? saved!.query : query).toLowerCase();
    const offset = cursor ? saved!.offset : 0;
    const version = String(++serial);
    const reduced = all.filter((r) => !term || r.text.toLowerCase().includes(term));
    // Keep pagination stable. Prioritize dialogs and mark changed controls.
    const ordered = reduced.sort((a, b) => Number(b.urgent) - Number(a.urgent));
    // Anchor the first slice near the visible controls after scrolling. Keep the complete order for pagination.
    let rotation = cursor ? saved!.rotation : 0;
    if (rotation) ordered.push(...ordered.splice(0, rotation));
    if (!cursor && !query && ordered.length > 15 && !ordered[0].urgent) {
      const [anchor, top] = await this.page.evaluate(`(()=>{const line=e=>e.innerText?.trim().split('\\n')[0];if(scrollY)for(let i=1;i<22;i++){
        let e=document.elementFromPoint(innerWidth/3,innerHeight*i/22);
        const t=e&&e.getBoundingClientRect().top>=0&&line(e);if(!t||t.length>=100)continue;
        while(e.parentElement?.offsetHeight<innerHeight/2)e=e.parentElement;
        return [t,line(e)];
      }return []})()`).catch(() => []) as string[];
      // The card is where its first line and the anchor stand closest: a price or a button may be on every card.
      let start = anchor ? ordered.findIndex(r => r.text.includes(anchor)) : -1, first = -1, gap = Infinity;
      if (anchor) ordered.forEach((r, i) => {
        if ((r.name || r.text).includes(top)) first = i;
        if (first >= 0 && r.text.includes(anchor) && i - first < gap) [start, gap] = [first, i - first];
      });
      rotation = Math.max(start, 0);
      ordered.push(...ordered.splice(0, rotation));
    }
    const lines: string[] = [];
    let used = 0;
    for (const row of ordered.slice(offset)) {
      const k = 'r' + ++serial;
      const changed = !!this.prior.size && !this.prior.has(row.key);
      // What a frame is still sending is shown without a ref: a second press would send it twice.
      const offered = !!row.ref && !(await this.isSending(row.ref));
      const line = (offered ? '[' + k + '] ' : '') + (changed ? '* ' : '') + row.text;
      if (lines.length && used + line.length > (query || cursor ? 2600 : 1550)) break;
      used += line.length + 1;
      lines.push(line);
      if (offered) this.shown.set(k, row);
    }
    this.prior = new Set(all.map((r) => r.key));
    const next = offset + lines.length;
    if (next < ordered.length) this.continuation = { id: 'p' + version, query: term, offset: next, rotation };
    const header =
      label(this.scrub(publicAddress(this.page.url())), 1200) + ' · ' + label(this.scrub(await this.page.title()));
    if (this.generation !== gen) throw stale();
    return (
      outsideSpan(header + '\n' + (lines.join('\n') || 'No matching content.')) +
      (this.continuation ? '\n' + (ordered.length - next) + ' more. Use state with cursor ' + this.continuation.id : '')
    );
  }
  async pick(ref?: string, selector?: string, readOnly = false): Promise<Picked> {
    const expected = ref ? this.shown.get(ref) : undefined;
    const gen = this.generation;
    const validate = () => {
      if (gen !== this.generation || this.page.isClosed()) throw stale();
    };
    if (!expected && !selector) throw stale();
    const fresh = expected ? await this.capture() : [];
    // The page may have built the control anew: the only one with this role, name and link in a row that reads the same.
    const kind = (r?: Row) => r?.key.slice(r.key.indexOf(','));
    const now = expected && (fresh.find((r) => r.key === expected.key) ??
      (/ \(item \d+ of \d+\)$/.test(expected.text) ? undefined : fresh.find((r) => r.listed && r.text === expected.text && r.near === expected.near && kind(r) === kind(expected))));
    if (expected && !now) throw stale();
    const loc = now ? this.page.getByRef(now.ref!) : this.page.locator(selector!);
    const count = await loc.count();
    if (count !== 1) throw selector ? new BrowserFault('Selector matched ' + count + ' elements. Use state and choose one ref.') : stale();
    const handle = await loc.elementHandle({ timeout: 1500 });
    try {
      if (expected && now) {
        const frame = await handle.ownerFrame();
        if (frame && this.reloaded.has(frame)) throw stale();
        // A second try passes beside words that merely tick, never when the row itself moved.
        const another = (list: Row[], near?: string) => list.some((r) => r.ref && r.key !== now.key && r.near === near);
        if (now.near !== expected.near && (!this.warned.has(now.key) || another(fresh, expected.near) || another([...this.shown.values()], now.near))) {
          this.warned.add(now.key);
          throw new BrowserFault('CHANGED. Text beside this control changed from ' + outsideSpan(label(expected.near)) + ' to ' + outsideSpan(label(now.near)) + ' Use state; if you still want it, choose it again.');
        }
        if (!readOnly) this.warned.delete(now.key);
        if (now.disabled) throw new BrowserFault('BLOCKED. This control is disabled. Fill what is missing, press Tab in the last field, then look again.');
      }
      validate();
      if (!readOnly) { this.shown.clear(); this.continuation = undefined; }
      return { handle, role: expected?.role ?? '', name: expected?.name ?? '', validate };
    } catch (e) {
      await handle.dispose().catch(() => { });
      throw e;
    }
  }
}

// A single bounded observation window. Readiness is never proof of an external transaction.
export async function settle(page: Page, signal: AbortSignal) {
  const end = Date.now() + 800;
  let last: string | undefined;
  while (Date.now() < end) {
    signal.throwIfAborted();
    const sample = await page
      .evaluate(
        'document.readyState === "loading" ? null : [location.href, document.body?.innerText.slice(0,4096), document.getElementsByTagName("*").length].join("|")',
      )
      .catch(() => null);
    if (typeof sample === 'string' && sample === last) return 'ready';
    last = typeof sample === 'string' ? sample : undefined;
    await new Promise((resolve) => setTimeout(resolve, 90));
  }
  return 'loading';
}
