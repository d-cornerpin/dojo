// Did the change stay? Fields the agent set are read again after its later acts, before a hand-in and before its reply:
// a page can take a value back after it was read. What went back leaves the record and is told once.
import { turnContext } from '../turn-context.js';
import { outsideSpan } from '../../tools/external-content.js';

/** `on` is the control itself; `back` says whether it holds again what it held before the agent set it; `undo` corrects the record. */
export type Fact = { what: string; on: unknown; back: () => Promise<boolean>; undo: () => void };

/** `last`: the agent is about to press or send, and what changes after that is its own doing. */
export async function tookBack(agentId: string, last = false): Promise<string> {
  const turn = turnContext(agentId);
  if (!turn?.watched?.length) return '';
  const now = await Promise.all(turn.watched.map((f) => f.back().catch(() => false)));
  const back = turn.watched.filter((_, i) => now[i]);
  turn.watched = last ? [] : turn.watched.filter((_, i) => !now[i]);
  for (const f of back) f.undo();
  return back.length ? '\n[Engine: the page took back what you set. These hold again what they held before: ' + outsideSpan(back.map((f) => f.what).join(', '))
    + ' Look at them before you say it is done, and send nothing a second time.]' : '';
}
