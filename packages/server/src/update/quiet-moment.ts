// A waiting update: its install and restart hold until no agent is mid-turn, or the owner's "Update now" ends the wait.

import { busyWith } from '../agent/agent-status.js';

const QUIET_RECHECK_MS = 5_000;

/** What one waiting update knows: the version it waits for, when it began waiting, and who is busy. */
export interface UpdateWait { target: string; since: string; waitingFor: string[] }

let waiting: { info: UpdateWait; go: () => void } | null = null;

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

/** Resolves at once when nothing is busy; otherwise waits until `busyWith()` is empty or `updateNow()` is called. */
export async function waitForQuietMoment(target: string, onWaiting: (busy: string[]) => void): Promise<void> {
  const busy = busyWith();
  if (busy.length === 0) return;
  let end!: () => void;
  const gone = new Promise<void>((resolve) => { end = resolve; });
  waiting = { info: { target, since: new Date().toISOString(), waitingFor: busy }, go: end };
  try {
    onWaiting(busy);
    // A stale `working` row is reset by the recovery sweep; the owner's "Update now" is the way out, so no time limit.
    const recheck = setInterval(() => {
      if (busyWith().length === 0) end();
    }, QUIET_RECHECK_MS);
    try {
      await gone;
    } finally {
      clearInterval(recheck);
    }
  } finally {
    waiting = null;
  }
}

/** The one sentence both the first answer and a repeated press give about a waiting update. */
export function waitingWords(target: string, busy: string[]): string {
  const names = new Intl.ListFormat('en', { type: 'conjunction' }).format(busy);
  return `${target} is downloaded and checked. It installs and Dojo restarts as soon as ${names} ${busy.length === 1 ? 'finishes' : 'finish'} what they are doing. "Update now" on the Update tab installs it at once.`;
}