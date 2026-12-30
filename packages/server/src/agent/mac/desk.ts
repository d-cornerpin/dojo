// Who works on the Mac's screen: one call at a time. A turn that acted keeps the screen until it ends, or until a call
// that goes before it acts. Only looking keeps nothing. A call that must wait for another agent's turn says so once, and
// the turn is free until its next one, which waits in the line.
import { onArrivalWhileBusy } from '../shared-state.js';
import { isPrimaryAgent } from '../../config/platform.js';
import { actingOnScreen, worksForPerson } from '../../screen-share/work.js';
import { SurfaceFault } from '../surface/list.js';
import type { TurnContext } from '../turn-context.js';
import { personsWaiting } from '../v2/owed.js';

interface Call { id: string; turn?: TurnContext; forPerson: boolean; acts: boolean; stop: AbortController; go: () => void }
let line: Call[] = [];
let running: Call | undefined, holder: Call | undefined;
/** Turns that lost the screen to another's act and have not been told. */
const lost = new WeakSet<TurnContext>();

/** A person's request goes before the engine's own work (a routine is no person), and the main agent before the others. */
const rank = (c: Call) => (c.forPerson || personsWaiting(c.id) > 0 ? 2 : 0) + (isPrimaryAgent(c.id) ? 1 : 0);

function next(): void {
  if (running || !line.length) return;
  const first = line.reduce((a, b) => (rank(b) > rank(a) ? b : a));
  running = !holder || first.id === holder.id || rank(first) > rank(holder) ? first : line.find((c) => c.id === holder!.id);
  if (!running) return;
  line = line.filter((c) => c !== running);
  if (running.acts && running.turn) {
    if (holder && holder.id !== running.id) lost.add(holder.turn!);
    holder = running;
  }
  running.go();
}

/** The turn is over, or gave the screen away: nothing of it goes on. */
export function leaveDesk(turn: TurnContext): void {
  for (const c of [running, ...line]) if (c?.turn === turn) c.stop.abort();
  if (holder?.turn === turn) holder = undefined;
  next();
}

/** Runs one call when the screen is its turn's. `run` is told when another agent acted since this turn's last act. */
export async function atDesk<T>(id: string, turn: TurnContext | undefined, acts: boolean, stop: AbortController, run: (moved: boolean) => Promise<T>): Promise<T> {
  const call: Call = { id, turn, forPerson: worksForPerson(id), acts, stop, go: () => { } };
  if (turn && holder && holder.id !== id && rank(call) <= rank(holder) && !turn.refusedOnceSigs.has('desk')) {
    turn.refusedOnceSigs.add('desk');
    throw new SurfaceFault('Another agent is working on this screen, and its work goes first. This step was not done yet. Do everything that needs no screen now. Your next mac_control call then waits for its place and goes on the moment the screen is free.', false);
  }
  turn?.atEnd.set('desk', () => leaveDesk(turn));
  const off = onArrivalWhileBusy(id, next);   // a person who writes now moves this call forward
  try {
    await new Promise<void>((go, fail) => {
      call.go = go;
      stop.signal.addEventListener('abort', () => {
        line = line.filter((c) => c !== call);
        fail(new SurfaceFault('Stopped while another agent used the screen. This step was not done.', false));
      }, { once: true });
      line.push(call);
      next();
    });
    if (acts) actingOnScreen(id);   // the live view shows who has the screen
    return await run(!!turn && acts && lost.delete(turn));
  } finally {
    off();
    if (running === call) { running = undefined; next(); }
  }
}
