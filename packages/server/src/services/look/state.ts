// Where a look left off, in the one config row it owns. Every cursor is exact and bounded: the message one
// is the row's own rising `seq`, the vault one is the pair (time, id) so rows sharing a timestamp are never
// lost at a cut. `inFlight` holds the cursors a look read but has not yet served, so a look that dies costs
// no change and a re-read repeats nothing.

import { getDb } from '../../db/connection.js';
import { setConfigValue } from '../../config/config-value.js';

export interface Cursors { msgSeq: number; vaultAt: string; vaultId: string }

export interface LookState {
  armed: boolean;
  cursors: Cursors;
  lastLookAt: number;
  // The moment the newest nightly report was last given fresh eyes; a report older than it starts nothing.
  lastFreshEyesAt: number;
  inFlight: { cursors: Cursors; labels: Record<string, string>; rereads: string[]; freshEyes?: true } | null;
}

/** The look as it is before the switch is ever turned on: off, and nothing read yet. */
const blank = (): LookState => ({
  armed: false, cursors: { msgSeq: 0, vaultAt: '', vaultId: '' }, lastLookAt: 0, lastFreshEyesAt: 0, inFlight: null,
});

export function readLookState(): LookState {
  try {
    const row = getDb().prepare(`SELECT value FROM config WHERE key = 'look_state'`).get() as { value: string } | undefined;
    // A row saved by an older build is read as a partial state; whatever it never held takes its blank value.
    const s = row ? JSON.parse(row.value) as Partial<LookState> : blank();
    // A state saved before re-reads carries an in-flight look with no re-read list: it re-reads nothing.
    if (s.inFlight && !Array.isArray(s.inFlight.rereads)) s.inFlight = { ...s.inFlight, rereads: [] };
    return { ...blank(), ...s };
  } catch {
    return blank();
  }
}

export function saveLookState(s: LookState): void {
  setConfigValue('look_state', JSON.stringify(s));
}
