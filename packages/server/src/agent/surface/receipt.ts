import { amendReceipt, writeToolReceipt } from '../../receipts/store.js';
import { turnContext } from '../turn-context.js';
import { redactText } from '../../inspect/redact.js';

/** The record of controls the engine set and read back: their roles and labels, never what was put in them. A form names
 *  the fields it `missed` as its error. Returns how one control is taken off the record when the page takes it back. */
export function recordAct(agentId: string, tool: string, action: string, controls: string[], missed: string[] = []): (control: string) => void {
  const set = [...controls], not = [...missed];
  const names = (list: string[]) => list.map((c) => redactText(c, [agentId]).slice(0, 120)).join(', ');
  const detail = () => ({
    set: action + (action === 'fill' || not.length ? ` ${set.length} of ${set.length + not.length}` : '') + ': ' + names(set),
    ...(not.length ? { error: 'not as asked: ' + names(not) } : {}),
  });
  const id = writeToolReceipt({ agentId, tool, tier: 2, basis: 'refetch', verified: true, taskId: turnContext(agentId)?.servedWork?.taskId, detail: detail() });
  return (control) => {
    not.push(...set.splice(set.indexOf(control), 1));
    amendReceipt(id, detail());
  };
}
