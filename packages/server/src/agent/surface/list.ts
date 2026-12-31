import { createHash, randomInt } from 'node:crypto';
import { outsideSpan } from '../../tools/external-content.js';
/** `ran` is false when the step was held before anything of it ran. */
export class SurfaceFault extends Error { constructor(words: string, readonly ran = true) { super(words); } }
export const hasRun = (e: unknown) => !(e instanceof SurfaceFault) || e.ran;
export const label = (v: unknown, max = 160) => {
  if (typeof v !== 'string') return '';
  const s = v.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069\s]+/gu, ' ').trim();
  return s.length > max ? s.slice(0, max) + '… (cut, use extract)' : s;
};
export type Row = { text: string; key: string; role: string; name: string; ref?: string; disabled: boolean; urgent: boolean; near?: string; listed?: boolean; value?: string; };
let serial = randomInt(10000, 900000);
/** An ID that was never given before. */
export const nextRef = () => 'r' + ++serial;
/** The roles that take a text, a state or a choice; any other act goes to any control. */
const takes = { text: /^(textbox|searchbox|combobox|spinbutton)$/, checked: /^(checkbox|radio|switch)$/, option: /^(combobox|listbox)$/ };
const plain = (s: string) => s.toLowerCase().replace(/[\s:*]+/g, ' ').trim();
export const stale = () => new SurfaceFault('STALE. Page or target changed. Use state and choose again. If it keeps changing, use a selector such as text=Buy now.');
export abstract class Surface<T extends Row = Row> {
  protected generation = 0;
  /** One code for all of the last look, field contents and what was not shown included: it changes when an act moved anything. */
  whole = '';
  protected shown = new Map<string, T>();
  private continuation?: { id: string; query: string; offset: number; rotation: number; };
  private prior = new Set<string>();
  private warned = new Set<string>();
  protected abstract capture(): Promise<T[]>;
  protected abstract header(): Promise<string>;
  protected reset() {}
  protected stale() { return stale(); }
  protected async isSending(_ref: string) { return false; }
  protected async anchor(_rows: T[]) { return 0; }
  /** What an ID of the last look stands for, in words that stay the same from look to look. */
  meaning(id: string) {
    return this.shown.get(id)?.text ?? (this.continuation?.id === id ? 'from ' + this.continuation.offset + ' of ' + this.continuation.query : id);
  }
  invalidate = () => {
    this.generation++;
    this.shown.clear();
    this.continuation = undefined;
  };

  async read(query = '', cursor?: string): Promise<string> {
    const saved = this.continuation;
    this.invalidate();
    this.reset();
    const gen = this.generation;
    const all = await this.capture();
    if (this.generation !== gen) throw this.stale();
    if (cursor && saved?.id !== cursor) throw this.stale();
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
      rotation = await this.anchor(ordered);
      ordered.push(...ordered.splice(0, rotation));
    }
    const lines: string[] = [];
    let used = 0;
    for (const row of ordered.slice(offset)) {
      const k = nextRef();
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
    this.whole = createHash('sha1').update(all.map((r) => r.text + ' ' + (r.value ?? '')).join('\n')).digest('hex');
    const next = offset + lines.length;
    if (next < ordered.length) this.continuation = { id: 'p' + version, query: term, offset: next, rotation };
    const header = await this.header();
    if (this.generation !== gen) throw this.stale();
    return (
      outsideSpan(header + '\n' + (lines.join('\n') || 'No matching content.')) +
      (this.continuation ? '\n' + (ordered.length - next) + ' more. Use state with cursor ' + this.continuation.id : '')
    );
  }

  /** The control behind an ID is still the one the list showed; words beside it may have moved. */
  async holds(ref: string) {
    const { expected, now } = await this.resolve(ref);
    if (now!.key !== expected!.key) throw stale();
  }
  /** Gives an act that names a control its ID: `ref` while it still stands for one, else the only control with these words. */
  async named(act: { name?: string; ref?: string; }) {
    const { name, ref } = act;
    if (!name || (ref && await this.resolve(ref).catch(() => undefined))) return;
    const kind = (['text', 'checked', 'option'] as const).find((k) => k in act);
    const able = (await this.capture()).filter((r) => r.ref && (!kind || takes[kind].test(r.role)));
    const exact = able.filter((r) => r.name === name), found = exact.length ? exact : able.filter((r) => plain(r.name) === plain(name));
    const [one, two] = found;
    const why = two ? found.length + ' controls are named ' : !one ? 'No control here' + (kind ? ' takes ' + kind + ' and' : '') + ' is named '
      : await this.isSending(one.ref!) ? 'Still being sent, so check for confirmation before repeating: ' : '';
    if (why) throw new SurfaceFault(why + JSON.stringify(name) + '. Nothing was done.' + (two ? ' Choose one by its ref.' : '') + '\n' +
      await this.read(two && found.every((r) => r.name === one.name) ? JSON.stringify(one.name) : ''));
    act.ref = [...this.shown].find(([, r]) => r.key === one.key)?.[0] ?? nextRef();
    this.shown.set(act.ref, one);
  }
  protected async resolve(ref?: string, selector?: string) {
    const expected = ref ? this.shown.get(ref) : undefined;
    if (!expected && !selector) throw stale();
    const fresh = expected ? await this.capture() : [];
    // The page may have built the control anew: the only one with this role, name and link in a row that reads the same.
    const kind = (r?: Row) => r?.key.slice(r.key.indexOf(','));
    const now = expected && (fresh.find((r) => r.key === expected.key) ??
      (/ \(item \d+ of \d+\)$/.test(expected.text) ? undefined : fresh.find((r) => r.listed && r.text === expected.text && r.near === expected.near && kind(r) === kind(expected))));
    if (expected && !now) throw stale();
    return { expected, fresh, now };
  }
  protected check(expected: T, now: T, fresh: T[], readOnly: boolean) {
    // A second try passes beside words that merely tick, never when the row itself moved.
    const another = (list: Row[], near?: string) => list.some((r) => r.ref && r.key !== now.key && r.near === near);
    if (now.near !== expected.near && (!this.warned.has(now.key) || another(fresh, expected.near) || another([...this.shown.values()], now.near))) {
      this.warned.add(now.key);
      throw new SurfaceFault('CHANGED. Text beside this control changed from ' + outsideSpan(label(expected.near, 300)) + ' to ' + outsideSpan(label(now.near, 300)) + ' Use state; if you still want it, choose it again.');
    }
    if (!readOnly) this.warned.delete(now.key);
    if (now.disabled) throw new SurfaceFault('BLOCKED. This control is disabled. Fill what is missing, press Tab in the last field, then look again.');
  }
  spend() { this.shown.clear(); this.continuation = undefined; }
}
