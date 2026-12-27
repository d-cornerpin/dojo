import { randomInt } from 'node:crypto';
import type { Page, ElementHandle } from 'playwright';
import { outsideSpan } from '../../tools/external-content.js';

export class BrowserFault extends Error { }
export function origin(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return 'unavailable';
  }
}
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
type Row = { text: string; key: string; role: string; name: string; ref?: string; disabled: boolean; urgent: boolean; near?: string; };
type Tree = Record<string, unknown>;
const asNode = (n: unknown): Tree => (n && typeof n === 'object' ? (n as Tree) : {});
const kids = (n: Tree) => (Array.isArray(n.children) ? n.children : []);
const wordsIn = (n: Tree): string => label([n.name ?? n.text, ...kids(n).map((c) => (typeof c === 'string' ? c : wordsIn(asNode(c))))].filter(Boolean).join(' '));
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
  const visit = (v: unknown, scope: string[], depth: number, modal: boolean) => {
    if (++count > 16000 || depth > 60) return;
    if (typeof v === 'string') {
      addText(v, modal);
      return;
    }
    const n = asNode(v);
    const role = String(n.role ?? '');
    const clickable = !interactive.has(role) && n.cursor === 'pointer';
    const raw = typeof n.name === 'string' && n.name ? n.name : clickable ? wordsIn(n) : '';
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
      out.push({ near: scrub((scope.length ? scope : [heading]).join(' ')), ref, key, text, role, name, disabled: n.disabled === true, urgent });
      if (clickable || fields.has(role) || ['button', 'link', 'option'].includes(role)) return;
    } else if (raw && role !== 'generic') addText(raw, urgent);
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
    for (const c of children) visit(c, next, depth + 1, urgent);
  };
  for (const n of tree) visit(n, [], 0, false);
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
const stale = () => new BrowserFault('STALE. Page or target changed. Use state and choose again.');
export type Picked = { handle: ElementHandle; role: string; name: string; validate: () => void; };
export class Observation {
  private generation = 0;
  private shown = new Map<string, Row>();
  private continuation?: { id: string; query: string; offset: number; rotation: number; signature: string; };
  private prior = new Set<string>();
  private warned = new Set<string>();
  constructor(
    readonly page: Page,
    readonly scrub: (s: string) => string,
  ) {
    page.on('framenavigated', this.invalidate);
    page.on('framedetached', this.invalidate);
    page.on('close', this.invalidate);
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
    const gen = this.generation;
    const all = await this.capture();
    if (this.generation !== gen) throw stale();
    const signature = JSON.stringify(all.map((r) => r.key));
    if (cursor && (!saved || saved.id !== cursor || saved.signature !== signature)) throw stale();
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
      const anchor = await this.page.evaluate(`(()=>{if(!scrollY)return '';for(let i=1;i<8;i++){
        const e=document.elementFromPoint(innerWidth/3,innerHeight*i/9);
        const t=e?.innerText?.trim().split('\\n')[0];if(t&&t.length<100)return t;
      }return ''})()`).catch(() => null);
      const at = anchor ? ordered.findIndex(r => r.text.includes(String(anchor))) : -1;
      if (at > 0) rotation = at;
      if (at > 0) ordered.push(...ordered.splice(0, at));
    }
    const lines: string[] = [];
    let used = 0;
    for (const row of ordered.slice(offset)) {
      const k = 'r' + ++serial;
      const changed = !!this.prior.size && !this.prior.has(row.key);
      const line = (row.ref ? '[' + k + '] ' : '') + (changed ? '* ' : '') + row.text;
      if (lines.length && used + line.length > (query || cursor ? 2600 : 1550)) break;
      used += line.length + 1;
      lines.push(line);
      if (row.ref) this.shown.set(k, row);
    }
    this.prior = new Set(all.map((r) => r.key));
    const next = offset + lines.length;
    if (next < ordered.length) this.continuation = { id: 'p' + version, query: term, offset: next, rotation, signature };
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
    const loc = expected ? this.page.getByRef(expected.ref!) : this.page.locator(selector!);
    const count = await loc.count();
    if (count !== 1) throw selector ? new BrowserFault('Selector matched ' + count + ' elements. Use state and choose one ref.') : stale();
    const handle = await loc.elementHandle({ timeout: 1500 });
    try {
      if (expected) {
        const fresh = await this.capture();
        const now = fresh.find((r) => r.key === expected.key);
        if (!now) throw stale();
        if (now.near !== expected.near && !this.warned.has(now.key)) {
          this.warned.add(now.key);
          throw new BrowserFault('CHANGED. Text beside this control changed from ' + outsideSpan(label(expected.near)) + ' to ' + outsideSpan(label(now.near)) + ' Use state; if you still want it, choose it again.');
        }
        if (!readOnly) this.warned.delete(now.key);
        if (expected.disabled) throw new BrowserFault('BLOCKED. This control is disabled.');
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
