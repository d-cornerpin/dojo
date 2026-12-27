// A waiting update: its install and restart hold until no agent is mid-turn, or the owner's "Update now" ends the wait.

import { busyWith } from '../agent/agent-status.js';

const QUIET_RECHECK_MS = 5_000;

/** What one waiting update knows: the version it waits for, when it began waiting, and who is busy. */
export interface UpdateWait { target: string; since: string; waitingFor: string[] }

let waiting: { info: UpdateWait; go: () => void } | null = null;
let failed: { target: string; message: string } | null = null;

/** The last install that failed (cleared when a new one starts); null when none. */
export const waitFailed = (): { target: string; message: string } | null => failed;
export function setWaitFailed(target: string, message: string): void { failed = { target, message }; }
export function clearWaitFailed(): void { failed = null; }

/** A press is answered within this: a tunnel ends a request after about 100 seconds. */
export const ANSWER_WITHIN_MS = 30_000;

/** The one waiting update's info, with `waitingFor` read fresh from `busyWith()`; null when nothing waits. */
export function updateWaiting(): UpdateWait | null {
  if (waiting === null) return null;
  return { ...waiting.info, waitingFor: busyWith() };
}

/** The owner's "Update now": ends the wait at once if one is waiting; false when nothing waits. */
export function updateNow(): boolean {
  if (waiting === null) return false;
  waiting.go();
  return true;
}

/** One update on its way at a time: `beginUpdate` takes the flag when the owner presses Update; `endUpdate` gives it back when that update ends, however it ends. Its `target` is known once the release is found. */
let onTheWay: { target?: string } | null = null;
export const beginUpdate = (): boolean => !onTheWay && (clearWaitFailed(), onTheWay = {}, true);
export const nameUpdate = (target: string): void => { onTheWay = { target }; };
export const updateOnTheWay = (): { target?: string } | null => onTheWay;
export const endUpdate = (): void => { onTheWay = null; };

/** Resolves at once when nothing is busy; otherwise waits until `busyWith()` is empty or `updateNow()` is called. */
export async function waitForQuietMoment(target: string, onWaiting: (busy: string[]) => void): Promise<void> {
  const busy = busyWith();
  if (busy.length === 0) return;
  let end!: () => void;
  const gone = new Promise<void>((resolve) => { end = resolve; });
  waiting = { info: { target, since: new Date().toISOString(), waitingFor: busy }, go: end };
  // No time limit: the owner's "Update now" is the way out.
  const recheck = setInterval(() => { if (busyWith().length === 0) end(); }, QUIET_RECHECK_MS);
  try {
    onWaiting(busy);
    await gone;
  } finally {
    clearInterval(recheck);
    waiting = null;
  }
}

/** The one sentence both the first answer and a repeated press give about a waiting update. */
export function waitingWords(target: string, busy: string[]): string {
  if (busy.length === 0) return `${target} is downloaded and checked. It installs now, and Dojo restarts in a moment.`;
  const names = new Intl.ListFormat('en', { type: 'conjunction' }).format(busy);
  return `${target} is downloaded and checked. It installs and Dojo restarts as soon as ${names} ${busy.length === 1 ? 'finishes' : 'finish'} what they are doing. "Update now" on the Update tab installs it at once.`;
}
