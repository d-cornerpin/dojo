// Did the change stay? Fields the agent set are read again after its later acts, before a hand-in and before its reply:
// a page or an app can take a value back after it was read. What went back leaves the record and is told once.
import { type TurnContext, turnContext } from '../turn-context.js';
import { outsideSpan } from '../../tools/external-content.js';

/** `on` is the control itself; `back` says whether it holds again what it held before the agent set it; `undo` corrects the record. */
export type Fact = { what: string; place: 'page' | 'app'; on: unknown; back: () => Promise<boolean>; undo: () => void };

/** The same words, whatever the letter case, spaces and signs a page or an app writes them with. */
const plain = (words: string) => words.toLowerCase().replace(/[\p{P}\p{S}\s]/gu, '');
/** Watches a control that held `before` and now holds `now`. `earlier` are the facts about the same control: they are no longer what the agent
 *  wants, unless it set the same thing again; then the one that stands corrects both records. */
export function watch(turn: TurnContext, fact: Fact, earlier: Fact[], before: string, now: string): void {
  if (plain(now) !== plain(before)) { turn.watched = (turn.watched ?? []).filter((f) => !earlier.includes(f)).concat(fact); return; }
  const [first] = earlier, undone = first?.undo;
  if (first) first.undo = () => { undone(); fact.undo(); };
}

/** `last`: the agent is about to press or send, and what changes after that is its own doing. */
export async function tookBack(agentId: string, last = false): Promise<string> {
  const turn = turnContext(agentId);
  if (!turn?.watched?.length) return '';
  const now = await Promise.all(turn.watched.map((f) => f.back().catch(() => false)));
  const back = turn.watched.filter((_, i) => now[i]);
  turn.watched = last ? [] : turn.watched.filter((_, i) => !now[i]);
  for (const f of back) f.undo();
  return back.length ? '\n[Engine: the ' + [...new Set(back.map((f) => f.place))].join(' and the ') + ' took back what you set. These hold again what they held before: ' + outsideSpan(back.map((f) => f.what).join(', '))
    + ' Look at them before you say it is done, and send nothing a second time.]' : '';
}
