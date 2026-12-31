import { z } from 'zod';
import { SurfaceFault, hasRun } from './list.js';
import { outsideSpan } from '../../tools/external-content.js';

/** A control ID however the model spelled it: 425, r425 or [r425]. */
export const refOf = (v: unknown) => { const n = /^\[?r?(\d+)\]?$/.exec(String(v ?? '').trim())?.[1]; return n ? 'r' + n : v; };

/** A call with every ID replaced by what it stands for, for the repeat rule: each look gives a control a new ID. */
export function byWords(args: Record<string, unknown>, words: (id: unknown) => unknown): Record<string, unknown> {
  const a = { ...args };
  for (const k of ['ref', 'cursor']) if (k in a) a[k] = words(refOf(a[k]));
  if (Array.isArray(a.fields)) a.fields = a.fields.map((f) => (f && typeof f === 'object' ? { ...f, ref: words(refOf(f.ref)) } : f));
  return a;
}

/** Keys a model sends blank are left out; a blank text on its own clears the field. */
function tidy(v: unknown) {
  if (!v || typeof v !== 'object') return v;
  const f: Record<string, unknown> = { ...v, ref: refOf((v as { ref?: unknown; }).ref) };
  for (const k of ['ref', 'name', 'checked', 'option', 'text'])
    if (f[k] == null || (f[k] === '' && (k !== 'text' || 'checked' in f || 'option' in f))) delete f[k];
  return f;
}
export const fields = z.array(z.preprocess(tidy, z.object({
  ref: z.string().min(1).max(80).optional(), name: z.string().min(1).max(200).optional(), text: z.string().max(16000).optional(),
  checked: z.boolean().optional(), option: z.string().min(1).max(500).optional(),
}).strict().refine((f) => (f.ref || f.name) && ['text', 'checked', 'option'].filter((k) => k in f).length === 1))).min(1).max(20);
/** One field as the tool texts show it. */
export const fieldItems = { type: 'object', properties: { ref: { type: 'string' }, text: { type: 'string' }, checked: { type: 'boolean' }, option: { type: 'string' } } };
export type Field = z.output<typeof fields>[number];

export type Change = {
  what: string;
  /** Throws when the control is no longer the one that was checked. */
  ready: () => Promise<void>;
  write: () => Promise<unknown>;
  /** True when it holds what was asked, else the words it holds now; null when it never shows them. */
  read: () => Promise<true | string | null>;
  /** Watches it to the end of the turn: `undo` runs when the page takes it back. */
  watch: (what: string, undo: () => void) => Promise<void>;
  close: () => Promise<void>;
};

/** Check every target, write in order up to the first surprise, then read back every field that was written.
 *  Nothing is undone: a stop leaves what was set, and the words say so field by field. `record` is told which controls hold what was asked and which do not, when any does; one that never shows its text is in neither. */
export async function fill(batch: Field[], prepare: (f: Field) => Promise<Change>, calm: () => Promise<void>, why: (e: unknown) => string,
  record: (set: Pick<Change, 'what' | 'watch'>[], missed: string[]) => Promise<void>, place = 'page') {
  const plan: Change[] = [];
  try {
    for (const f of batch) {
      try {
        if (batch.findIndex((g) => g.ref === f.ref) < plan.length) throw new SurfaceFault('Use each control only once.');
        plan.push(await prepare(f));
      } catch (e) { throw new SurfaceFault('Step ' + (plan.length + 1) + ': ' + why(e) + ' Nothing was done.', hasRun(e)); }
    }
    // A text the page wrote in its own form is kept; one it emptied, and any other control that differs, is not.
    const kept = (i: number, now?: true | string | null) => now === true || now === null || (!!now && batch[i].text !== undefined);
    const look = (c: Change) => c.read().catch(() => undefined);
    let begun = 0, written = 0, stop = '', ran = true;
    try {
      for (const c of plan) {
        await calm();
        await c.ready();
        begun++;
        await c.write();
        written++;
        const now = await look(c);
        if (!kept(begun - 1, now)) throw new SurfaceFault(`The ${place} ` + (now === undefined ? 'changed.' : 'did not keep this field.'));
      }
      await calm();
    } catch (e) { stop = ' Stopped: ' + why(e); ran = written > 0 || hasRun(e); }
    let failed = !!stop;
    const lines: string[] = [], set: Pick<Change, 'what' | 'watch'>[] = [], missed: string[] = [];
    for (const [i, c] of plan.entries()) {
      const held = i < begun ? await look(c) : undefined, now = held === null && i >= written ? undefined : held;
      const what = c.what + (batch[i].checked === false ? ' unchecked' : '');
      if (now === true) set.push({ what, watch: c.watch }); else if (now !== null) missed.push(what);
      if (i < begun && !kept(i, now)) failed = true;
      lines.push(i + 1 + '. ' + c.what + ': ' + (i >= begun ? 'not reached' : now === true ? 'set and read back' : now === null ? 'set, its text is hidden and was not read back'
        : now === undefined ? (i < written ? 'written, and ' : '') + 'could not be read back' : (i < written ? 'changed by the ' + place : 'not set') + ', now reads ' + JSON.stringify(now)));
    }
    const words = set.length + ' of ' + plan.length + ' fields set and read back.' + stop + (failed ? ' What was set stays set.' : missed.length ? ` Check what the ${place} changed.` : '') + '\n' + outsideSpan(lines.join('\n'));
    if (set.length) await record(set, missed);
    return { words, failed, ran };
  } finally { await Promise.all(plan.map((c) => c.close().catch(() => { }))); }
}
