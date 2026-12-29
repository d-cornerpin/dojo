import { writeToolReceipt } from '../../receipts/store.js';
import { turnContext } from '../turn-context.js';
import { redactText } from '../../inspect/redact.js';

/** The record of controls the engine set and read back: their roles and labels, never what was put in them. A fill names
 *  the fields it `missed` as its error. */
export function recordAct(agentId: string, tool: string, action: string, controls: string[], missed: string[] = []) {
  const names = (list: string[]) => list.map((c) => redactText(c, [agentId]).slice(0, 120)).join(', ');
  writeToolReceipt({ agentId, tool, tier: 2, basis: 'refetch', verified: true, taskId: turnContext(agentId)?.servedWork?.taskId, detail: { set: action + ': ' + names(controls), ...(missed.length ? { error: 'not as asked: ' + names(missed) } : {}) } });
}
