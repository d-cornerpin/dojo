// `mac_control`: the windows of Mac apps as one list of controls, looked at and worked through the resident helper.
import { outsideSpan } from '../../tools/external-content.js';
import { type Change, type Field, byWords, fill } from '../surface/fill.js';
import { tookBack, watch } from '../surface/late.js';
import { type Named, screenRead } from '../surface/picture.js';
import { recordAct } from '../surface/receipt.js';
import { type Row, Surface, SurfaceFault, hasRun, label, nextRef } from '../surface/list.js';
import { isPrimaryAgent } from '../../config/platform.js';
import { getEffectiveVisionModel } from '../../services/vision-model.js';
import { bounded } from '../browser/control.js';
import { endMacRequest, handMacOver, macRequests } from '../browser/handoff.js';
import { untilUserStop } from '../stop-waiters.js';
import { type TurnContext, turnContext } from '../turn-context.js';
import { type MacAction, macCall, macLooks } from './contract.js';
import { atDesk, leaveDesk } from './desk.js';
import { FAULTS, PersonFault, type Reply, type Target, generation, request } from './helper.js';

type Ask = <T extends 'read' | 'inspect' | 'act' | 'apps' | 'open' | 'input' | 'window'>(op: T, args?: Record<string, unknown>, ms?: number) => Promise<Reply<T>>;
type Scope = { app?: string; menu?: boolean };
type Entry = Row & { target: Target; takes: '' | 'text' | 'checked' | 'option' };
const ROLES: Record<string, string> = {
  AXTextField: 'textbox', AXSecureTextField: 'textbox', AXTextArea: 'textbox', AXComboBox: 'textbox', AXCheckBox: 'checkbox', AXSwitch: 'checkbox',
  AXRadioButton: 'radio', AXPopUpButton: 'popup', AXButton: 'button', AXStaticText: 'text', AXMenuItem: 'menuitem',
};
const VERBS = { text: 'type', checked: 'check', option: 'select' } as const;

function entry(target: Target): Entry {
  const role = ROLES[target.role] ?? target.role.replace(/^AX/, '').toLowerCase();
  const name = label(target.name, 300), near = label(target.near, 300);
  const takes = target.editable ? 'text' : role === 'checkbox' || role === 'radio' ? 'checked' : role === 'popup' ? 'option' : '';
  const value = target.secure ? 'its text is hidden' : takes === 'checked' ? 'checked=' + (target.value === '1')
    : target.value ? '= ' + JSON.stringify(target.value) : takes === 'text' ? 'empty' : '';
  const text = [near && near + ' >', role, JSON.stringify(name), value, !target.enabled && 'disabled', takes && 'use ' + VERBS[takes] + ' with ' + takes].filter(Boolean).join(' ');
  return {
    text, role, name, near, target, takes, disabled: !target.enabled, urgent: false,
    key: JSON.stringify([role, name, near, value, target.enabled]), ref: target.press || takes ? String(target.token) : undefined,
  };
}

/** The fields whose text the app was not seen to take, by app and words. */
const untaken = new Set<string>();

/** The named controls as they are now, from one walk of their window, which serves until `again`. */
function looking(ask: Ask, tokens: number[]) {
  let seen: Promise<Reply<'inspect'>> | undefined;
  return {
    again: () => { seen = undefined; },
    at: async (token: number) => {
      const found = (await (seen ??= ask('inspect', { tokens }))).rows.find((r) => r.token === token);
      if (!found) throw new SurfaceFault(FAULTS.stale);
      return found;
    },
  };
}
type Look = ReturnType<typeof looking>;

class Mac extends Surface<Entry> {
  private window!: Reply<'read'>;
  private scope: Scope = {};
  private about = '';
  /** The window the latest picture shows, until an agent acts or the turn ends, and the places named in it. */
  shot?: { app: string; window: number; frame: number[] };
  private places = new Map<string, Named>();
  /** The controls asked about at this moment: one question to the helper answers for all of them. */
  private asked?: { tokens: number[]; reply: Promise<Reply<'held'>> };
  constructor(private readonly id: string) { super(); }
  /** Acted on without a visible result: the next list shows it without an ID, so that it is not done twice. */
  quiet?: Entry;
  private field(r: Entry) { return [this.window.app, r.role, r.near, r.name]; }
  /** Whether the app may not have this field's text yet; `taken` sets it. */
  unsaved(r: Entry, taken?: boolean) {
    const field = JSON.stringify(this.field(r));
    if (taken !== undefined) untaken[taken ? 'delete' : 'add'](field);
    return untaken.has(field);
  }
  protected async capture() {
    const same = (r: Entry) => (['role', 'name', 'near'] as const).every((k) => r[k] === this.quiet?.[k]);
    return this.window.rows.map(entry).map((r) => (same(r) ? { ...r, ref: undefined } : r));
  }
  protected async header() {
    const w = this.window;
    return [label(w.app) + ' · ' + label(w.title, 300), w.sheet !== undefined && 'Dialog: ' + label(w.sheet, 300), this.about].filter(Boolean).join('\n');
  }
  private notes() {
    const w = this.window, short = w.hiddenPage || w.omitted || !w.rows.some((r) => r.press || r.editable);
    return [
      w.hiddenPage && 'Part of this window is drawn as a web page, and its controls cannot be listed here. If it is a website, open it with web_browse.',
      w.omitted && 'Some controls are missing from this list: the window has too many.',
      w.unanswered && w.unanswered + ' parts of the window did not answer. Use state again in a few seconds.',
      short && getEffectiveVisionModel(this.id) && 'For what this list does not show, use display with app: a picture of this window, with IDs to click.',
    ].filter(Boolean).map((n) => '\n' + n).join('');
  }
  protected override stale() { return new SurfaceFault('STALE. This is not from your latest list or picture, or the screen was used since that picture. Use state, or display for a new picture, and choose again.'); }
  /** Without a scope: the window of the app looked at last. `about` is the act before, in the app's words,
   *  so that they stand in the one part that is marked as the app's. */
  async show(ask: Ask, scope: Scope = { app: this.scope.app }, about = '', query = '', cursor?: string) {
    const next = cursor ? this.scope : scope;
    const window = await ask('read', next);
    Object.assign(this, { window, scope: next, about });
    const view = await this.read(query, cursor);
    this.quiet = undefined;
    return view + this.notes();
  }
  /** A picture of one window. Its places are good for one act: what the act changes is not in the picture. */
  async picture({ number, frame, app: name }: Reply<'window'>, query?: string) {
    this.shot = undefined;
    if (!number) throw new SurfaceFault('This window cannot be pictured on its own: it is not on the screen, or another one lies exactly there. Use open with app and try again, or display without app.');
    const [x, y, width, height] = frame;
    return screenRead(this.id, { query, window: { id: number, box: { x, y, width, height }, open: () => request('window', { app: name }).then((w) => w.number === number, () => false), ids: (points) => {
      this.shot = { app: name, window: number, frame };
      turnContext(this.id)?.atEnd.set('picture', () => { this.shot = undefined; });
      this.places = new Map(points.map((p) => [nextRef(), p]));
      return [...this.places].map(([ref, [what, px, py]]) => `[${ref}] ${label(what)}` + (points.filter((p) => p[0] === what).length > 1 ? ` (at ${px}, ${py})` : '')).join(', ');
    } } });
  }
  place(ref?: string) { return this.shot && ref ? this.places.get(ref) : undefined; }
  override meaning(id: string) { return this.places.get(id)?.[0] ?? super.meaning(id); }
  /** What one agent did may have changed the window in another's picture too. */
  override spend() { super.spend(); for (const m of macs.values()) m.shot = undefined; }
  /** To the end of the turn: the app may take back what it was seen to hold. Once a person has worked beside the agent, a change may be theirs. */
  watch(r: Entry, wanted: string, what: string, undo: () => void) {
    const turn = turnContext(this.id), { token, value: before = '' } = r.target, life = generation();
    if (!turn) return;
    // Another choice among radio buttons undoes the first one, and which of them belong together is not known.
    const on = JSON.stringify(r.role === 'radio' ? [this.window.app, r.role] : this.field(r));
    const back = async () => {
      if (turn.goesOnBesideOwner || life !== generation()) return false;
      const now = await this.now(token);
      return !!now && (now.value ?? '') === before;
    };
    watch(turn, { what, place: 'app', on, undo, back }, (turn.watched ?? []).filter((f) => f.on === on), before.slice(0, 80), wanted.slice(0, 80));
  }
  private async now(token: number) {
    const tokens: number[] = [], stop = new AbortController();
    const all = this.asked ??= { tokens, reply: Promise.resolve().then(() => {
      this.asked = undefined;
      // In the screen's order, but the reply does not wait for another agent's turn: then nothing is said.
      return bounded(atDesk(this.id, undefined, false, stop, () => request('held', { tokens })), 1500).finally(() => stop.abort());
    }) };
    all.tokens.push(token);
    return (await all.reply).rows.find((r) => r.token === token);
  }
  tokens(refs: string[]) { return refs.flatMap((r) => this.shown.get(r)?.target.token ?? []); }
  async pick(ref: string, ask: Ask, look?: Look) {
    const expected = this.shown.get(ref);
    if (!expected) throw this.stale();
    const { token } = expected.target;
    const now = entry(await (look ?? looking(ask, [token])).at(token));
    if (now.role !== expected.role || now.name !== expected.name) throw new SurfaceFault('CHANGED. This is another control now. Choose again.');
    this.check(expected, now, await this.capture(), false);
    return { ...expected, at: now.target.at };
  }
  /** Where a hand presses a control: the middle of the part that shows, or a place in the picture. An app looked at by its name must be in front, so that no other window lies there. */
  async point(ref: string, ask: Ask) {
    const place = this.place(ref);
    if (place) return { x: place[1], y: place[2], ...this.shot! };
    const { at } = await this.pick(ref, ask);
    if (this.scope.menu) throw new SurfaceFault('A command of the menu bar takes only a plain click.');
    if (!at) throw new SurfaceFault(FAULTS.unseen);
    return { x: at[0], y: at[1], control: true, app: this.scope.app && this.window.app };
  }
}
const macs = new Map<string, Mac>();
let helperLife = -1;
/** Each agent has a list of its own, and its app. All of them end with the helper that gave the IDs. */
function listOf(id: string): Mac {
  if (helperLife !== generation()) { macs.clear(); helperLife = generation(); }
  return macs.get(id) ?? macs.set(id, new Mac(id)).get(id)!;
}
/** For the repeat rule: a call by its controls' words, and what an act left in the window. */
export const countedArgs = (agentId: string, args: Record<string, unknown>) => byWords(args, (id) => listOf(agentId).meaning(String(id)));
export const pageLeft = (agentId: string) => listOf(agentId).whole;

const fail = (e: unknown) => (e instanceof SurfaceFault ? e.message : 'The app could not be checked. Use state before repeating.');
const begun = new WeakSet<TurnContext>();
/** The helper for one call: it is told where a turn begins, and when the agent goes on beside a person. */
function helperFor(id: string, signal: AbortSignal): Ask {
  const turn = turnContext(id);
  return async (op, args, ms) => {
    const begin = op !== 'apps' && op !== 'window' && (!turn || !begun.has(turn));
    if (begin && turn) begun.add(turn);
    try { return await request(op, { ...args, begin, anyway: turn?.goesOnBesideOwner }, signal, ms); }
    catch (e) {
      if (turn && e instanceof PersonFault) turn.goesOnBesideOwner = true;
      throw e;
    }
  };
}

/** What a call did: the control it was about, and the fields whose text the app was not seen to take. */
type Done = { about: string; unsaved: string[] };
/** One control and its change. A form's controls are looked at together: `form` is their one look. */
async function prepare(mac: Mac, f: Partial<Field> & { ref: string }, ask: Ask, done: Done, form?: Look) {
  const row = await mac.pick(f.ref, ask, form), t = row.target, what = row.role + ' ' + JSON.stringify(row.name);
  const given = (['text', 'checked', 'option'] as const).find((k) => f[k] !== undefined);
  if (given ? given !== row.takes : !t.press)
    throw new SurfaceFault(row.takes ? 'This ' + row.role + ' takes ' + row.takes + '.' : t.press ? 'This control can only be clicked.' : 'This is no control.');
  const wanted = f.text ?? f.option ?? (f.checked ? '1' : '0');
  const reads = (v = '') => (row.takes === 'checked' ? (v === '1' ? 'checked' : 'not checked') : v);
  let whole = false;
  /** In a form, what the act itself read back: it answers the read that follows the write. */
  let told: string | undefined;
  // The helper gives the first 80 characters of a text; it compared the whole one itself when it was written.
  const holds = (v = '') => v === wanted || (whole && v.endsWith('…') && wanted.startsWith(v.slice(0, -1)));
  return {
    what, was: JSON.stringify(reads(t.value)), wanted: JSON.stringify(reads(wanted)),
    ready: async () => { },   // the helper compares the control once more itself, right before it acts
    /** Words when there is nothing to read back. */
    write: async () => {
      const loose = mac.unsaved(row);
      if (given === 'text') mac.unsaved(row, false);   // until the app is seen to take it: the answer may never come
      form?.again();
      const r = await ask('act', { kind: given ? VERBS[given] : 'click', token: t.token, text: wanted, expected: t.value });
      const unsaved = mac.unsaved(row, r.taken ?? !loose);
      if (r.status === 'unchanged') mac.quiet = row;
      if (!given) return r.status === 'unchanged' ? 'Pressed, and nothing changed in the window yet. It may still be working. Use state before you press it again.'
        : r.sheet !== undefined ? 'Pressed, and a dialog opened.' : 'Pressed. The window changed. Check the result.';
      if (r.sheet !== undefined) throw new SurfaceFault('Sent, then a dialog opened. Answer it, then look at this control again.');
      if (r.status === 'unchanged') throw new SurfaceFault('It stayed as it was. It may still be working. Use state before you try again.');
      if (r.status === 'gone') throw new SurfaceFault('Sent, but the window changed before it could be checked.');
      if (unsaved) done.unsaved.push(what);
      whole = r.status !== 'reformatted';
      if (form) told = r.status === 'already' ? wanted : r.value ?? '';
      return r.status !== 'already' ? '' : given === 'text' ? 'It shows this text already. Nothing was done.' : 'Already as asked. Nothing was done.';
    },
    read: async () => {
      if (t.secure) return null;
      const value = told ?? (await (form ?? looking(ask, [t.token])).at(t.token)).value;
      told = undefined;
      return holds(value) || reads(value);
    },
    watch: async (name, undo) => mac.watch(row, wanted, name, undo),
    close: async () => { },
  } satisfies Change & Record<string, unknown>;
}

async function act(id: string, a: Extract<MacAction, { action: 'click' | 'type' | 'check' | 'select' }> & { ref: string }, ask: Ask, done: Done) {
  const c = await prepare(listOf(id), a, ask, done);
  done.about = 'Last act: ' + c.what;
  const said = await c.write();
  if (said) return said;
  const now = await c.read().catch(() => { throw new SurfaceFault('Sent, but the control is no longer there to read back. Check the result.'); });
  if (now === null) return 'Typed. Its text is hidden, so it was not read back.';
  done.about += now === true ? ' is ' + c.wanted + ' now, was ' + c.was : ' is ' + JSON.stringify(now) + ' now, asked for ' + c.wanted;
  if (now === true) {
    if (!done.unsaved.length) {
      const undo = recordAct(id, 'mac_control', a.action === 'check' && !a.checked ? 'uncheck' : a.action, [c.what]);
      await c.watch(c.what, () => undo(c.what));
    }
    return 'Set and read back.';
  }
  if (a.action === 'type' && now) return 'The app changed the text.';
  throw new SurfaceFault('The app did not keep what was asked.');
}

type Work = Exclude<MacAction, { action: 'hand_over' | 'take_back' }>;
type Hand = Extract<MacAction, { action: 'press' | 'hover' | 'scroll' | 'click' | 'type' }>;
/** Keys, pointer and wheel as a hand uses them: they reach what lies there, so nothing is read back. */
async function byHand(mac: Mac, a: Hand, ask: Ask): Promise<string> {
  const at = 'ref' in a && a.ref ? await mac.point(a.ref, ask) : 'x' in a ? { x: a.x, y: a.y } : { app: 'app' in a ? a.app : undefined };
  const shot = mac.shot;
  mac.spend();
  const text = a.action === 'type' && a.text ? a.text : undefined, key = 'key' in a ? a.key : undefined;
  const { focus } = await ask('input', {
    ...at, text, key,
    ...(a.action === 'click' && { clicks: { left: 1, right: 1, double: 2, triple: 3 }[a.button], right: a.button === 'right' }),
    ...(a.action === 'scroll' && { lines: a.scroll_direction === 'up' ? a.scroll_amount : -a.scroll_amount }),
  }, (at.app ? 15_000 : 5000) + 10 * (text?.length ?? 0)).catch((e) => { if (e instanceof PersonFault && !e.begun) mac.shot = shot; throw e; });   // nothing was done: the picture still serves
  const place = at.x === undefined ? '' : ` at (${Math.round(at.x)}, ${Math.round(at.y!)})`;
  const did = a.action === 'click' ? `Clicked ${a.button}${place}.` : a.action === 'hover' ? `The pointer is${place}.`
    : a.action === 'scroll' ? `Scrolled ${a.scroll_direction} ${a.scroll_amount} lines${place}.`
      : [text && `Typed ${text.length} characters.`, key && `Pressed ${key}.`].filter(Boolean).join(' ');
  return did + ' Not checked: use state or display to see what it did.' + (focus && ROLES[focus] ? ` The keyboard is in a ${ROLES[focus]}.` : '');
}

async function perform(id: string, a: Work, signal: AbortSignal, moved = false): Promise<string> {
  const ask = helperFor(id, signal), mac = listOf(id);
  if (a.action === 'apps') return 'Apps with a window, * is in front:\n' + outsideSpan((await ask('apps')).apps.map((v) => (v.front ? '* ' : '') + label(v.name) + (v.scriptable ? ' (scriptable)' : '')).join('\n'));
  if (a.action === 'state' || a.action === 'menu') return mac.show(ask, { app: a.app, menu: a.action === 'menu' }, '', a.query, a.cursor);
  if (a.action === 'display') {
    const seen = await (a.app ? mac.picture(await ask('window', { app: a.app }), a.query) : screenRead(id, a));
    if (seen.startsWith('Error: ')) throw new SurfaceFault(seen.slice(7));
    return seen;
  }
  const ref = 'ref' in a ? a.ref : undefined, place = mac.place(ref);
  if (place && a.action !== 'click' && a.action !== 'scroll') throw new SurfaceFault('This is a place in a picture: it takes only click and scroll. Nothing was done. Click it, then use type without a ref.');
  if (a.action === 'press' || a.action === 'hover' || a.action === 'scroll' || (a.action === 'click' && (!ref || place || a.button !== 'left')) || (a.action === 'type' && !ref)) {
    if (moved && !ref && !('app' in a && a.app)) throw new SurfaceFault('Another agent used the screen since your last step, so another window may be in front. This step was not done. Use state, then go on.', false);
    return byHand(mac, a, ask);
  }
  if (a.action === 'open') {
    await ask('open', { app: a.app }, 15_000);
    return mac.show(ask, { app: a.app }).catch(() => 'Opened. Its window could not be read yet. Use state in a few seconds.');
  }
  const done: Done = { about: '', unsaved: [] };
  const after = async (words: string) => {
    mac.spend();
    const loose = done.unsaved.join(', ');
    return words + (loose ? ' The app may not have saved the text yet: it shows, but the field was not seen to give it to the app. With the app in front, use press with key tab to leave the field, then use state.' : '')
      + '\n' + await mac.show(ask, undefined, done.about + (loose && '\nMaybe not saved: ' + loose)).catch(() => 'The window could not be read. Use state before repeating.');
  };
  const life = generation();
  try {
    if (a.action !== 'fill') return await after(await act(id, { ...a, ref: a.ref! }, ask, done));
    const form = looking(ask, mac.tokens(a.fields.map((f) => f.ref!)));
    const { words, failed, ran } = await fill(a.fields, (f) => prepare(mac, { ...f, ref: f.ref! }, ask, done, form), async () => { if (signal.aborted) throw new SurfaceFault('Stopped.'); }, fail, async (set, missed) => {
      const kept = set.filter((c) => !done.unsaved.includes(c.what));   // a text the app may not have is on record as missed
      if (!kept.length) return;
      const undo = recordAct(id, 'mac_control', 'fill', kept.map((c) => c.what), [...missed, ...done.unsaved.filter((c) => !missed.includes(c))]);
      for (const c of kept) await c.watch(c.what, () => undo(c.what));
    }, 'app');
    if (failed) throw new SurfaceFault(words, ran);
    return await after(words);
  } catch (e) {
    // After a stand-back nothing was done and the IDs stay good; after a Stop or the helper's end nothing more is asked.
    if (e instanceof PersonFault || signal.aborted || generation() !== life) throw e;
    throw new SurfaceFault(await after(fail(e)), hasRun(e));
  }
}

/** The screen's order (`desk.ts`). A picture and the list of apps move nothing and wait for nobody; so do the hand-overs. */
async function take(id: string, a: MacAction, stop: AbortController): Promise<string> {
  const turn = turnContext(id);
  if (a.action === 'take_back') {
    const open = macRequests().filter((r) => r.agentId === id || isPrimaryAgent(id));
    // The work it was asked for, when this turn is not that work's own, is called to go on.
    for (const r of open) endMacRequest(r, r.agentId !== id ? 'taken' : r.taskId && r.taskId !== turn?.servedWork?.taskId ? 'over' : undefined);
    return open.length ? 'The hand-over has ended. Use state, then go on.' : 'No hand-over of yours is open.';
  }
  if (a.action === 'hand_over') {
    handMacOver(id, a.reason);
    if (turn) leaveDesk(turn);
    return 'This Mac is with the owner, and the request is open with them already, so open no task for it. Tell them in one reply what to finish, and that they give the Mac back with Return to agent or by answering in the chat. Then end your turn: you are called when they do.';
  }
  const acts = !macLooks(a);
  const go = async (moved = false) => beside(id, acts) + await perform(id, a, stop.signal, moved);
  if (acts) beside(id, acts);   // refused before it takes a place in the line
  return a.action === 'apps' || a.action === 'display' ? go() : atDesk(id, turn, acts, stop, go);
}

/** An open hand-over: the main agent, and the agent that made it, go on beside the owner with a line; another agent does nothing on the screen. */
function beside(id: string, acts: boolean): string {
  const open = macRequests(), main = isPrimaryAgent(id);
  const other = open.find((r) => r.agentId !== id), turn = turnContext(id);
  if (other && !main && !acts) return '';
  if (other && !main) throw new SurfaceFault(`The owner has this Mac in hand for ${JSON.stringify(other.reason)}. This step was not done. Go on with work that needs no screen, or say in your reply that it waits for them.`, false);
  if (!open.length) return '';
  if (main && turn) turn.goesOnBesideOwner = true;
  return `The owner may be using this Mac now: the hand-over ${JSON.stringify(open.map((r) => r.reason).join('; '))} is still open. This call went on beside them. If they are done, use take_back.\n`;
}

/** What these acts change in a window is the agent's own doing, or the owner's. */
const presses = (a: MacAction) => a.action === 'click' || a.action === 'press' || a.action === 'hand_over' || (a.action === 'type' && !a.ref);

/** The door's code for a call that never ran: the work it was for is still open. */
const NEVER_RAN = 'INVALID_ARGS' as const;
export async function control(id: string, args: Record<string, unknown>) {
  const call = macCall(args);
  if (typeof call === 'string') return { isError: true, errorCode: NEVER_RAN, content: 'Error: ' + call };
  const stop = untilUserStop(id), ac = new AbortController();
  if (stop.already) { stop.dispose(); return { isError: true, errorCode: NEVER_RAN, content: 'Error: Not started: the agent was stopped.' }; }
  void stop.stopped.then(() => ac.abort());
  try {
    const before = presses(call) ? await tookBack(id, true) : '';
    const said = await take(id, call, ac).then((content) => ({ isError: false, content }), (e) => ({ isError: true, content: 'Error: ' + fail(e), ...(!hasRun(e) && { errorCode: NEVER_RAN }) }));
    return { ...said, content: said.content + before + (ac.signal.aborted ? '' : await tookBack(id)) };
  }
  finally { stop.dispose(); }
}
