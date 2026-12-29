import { z } from 'zod';
import { SurfaceFault } from './list.js';
import { outsideSpan } from '../../tools/external-content.js';

/** A control ID however the model spelled it: 425, r425 or [r425]. */
export const refOf = (v: unknown) => { const n = /^\[?r?(\d+)\]?$/.exec(String(v ?? '').trim())?.[1]; return n ? 'r' + n : v; };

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
export type Field = z.output<typeof fields>[number];

export type Change = {
  what: string;
  /** Throws when the control is no longer the one that was checked. */
  ready: () => Promise<void>;
  write: () => Promise<unknown>;
  /** True when it holds what was asked, else the words it holds now. */
  read: () => Promise<true | string>;
  /** Watches it to the end of the turn: `undo` runs when the page takes it back. */
  watch: (what: string, undo: () => void) => Promise<void>;
  close: () => Promise<void>;
};

/** Check every target, write in order up to the first surprise, then read back every field that was written.
 *  Nothing is undone: a stop leaves what was set, and the words say so field by field. `record` is told which controls hold what was asked and which do not, when any does. */
export async function fill(batch: Field[], prepare: (f: Field) => Promise<Change>, calm: () => Promise<void>, why: (e: unknown) => string,
  record: (set: Pick<Change, 'what' | 'watch'>[], missed: string[]) => Promise<void>) {
  const plan: Change[] = [];
  try {
    for (const f of batch) {
      try {
        if (batch.findIndex((g) => g.ref === f.ref) < plan.length) throw new SurfaceFault('Use each control only once.');
        plan.push(await prepare(f));
      } catch (e) { throw new SurfaceFault('Step ' + (plan.length + 1) + ': ' + why(e) + ' Nothing was done.'); }
    }
    // A text the page wrote in its own form is kept; one it emptied, and any other control that differs, is not.
    const kept = (i: number, now?: true | string) => now === true || (!!now && batch[i].text !== undefined);
    const look = (c: Change) => c.read().catch(() => undefined);
    let begun = 0, written = 0, stop = '';
    try {
      for (const c of plan) {
        await calm();
        await c.ready();
        begun++;
        await c.write();
        written++;
        const now = await look(c);
        if (!kept(begun - 1, now)) throw new SurfaceFault(now === undefined ? 'The page changed.' : 'The page did not keep this field.');
      }
      await calm();
    } catch (e) { stop = ' Stopped: ' + why(e); }
    let failed = !!stop;
    const lines: string[] = [], set: Pick<Change, 'what' | 'watch'>[] = [], missed: string[] = [];
    for (const [i, c] of plan.entries()) {
      const now = i < begun ? await look(c) : undefined;
      const what = c.what + (batch[i].checked === false ? ' unchecked' : '');
      if (now === true) set.push({ what, watch: c.watch }); else missed.push(what);
      if (i < begun && !kept(i, now)) failed = true;
      lines.push(i + 1 + '. ' + c.what + ': ' + (i >= begun ? 'not reached' : now === true ? 'set and read back'
        : now === undefined ? 'could not be read back' : (i < written ? 'changed by the page' : 'not set') + ', now reads ' + JSON.stringify(now)));
    }
    const words = set.length + ' of ' + plan.length + ' fields set and read back.' + stop + (failed ? ' What was set stays set.' : set.length < plan.length ? ' Check what the page changed.' : '') + '\n' + outsideSpan(lines.join('\n'));
    if (set.length) await record(set, missed);
    return { words, failed };
  } finally { await Promise.all(plan.map((c) => c.close().catch(() => { }))); }
}
