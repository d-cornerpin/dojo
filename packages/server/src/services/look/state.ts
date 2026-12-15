// Where a look left off, in the one config row it owns. Every cursor is exact and bounded: the message one
// is the row's own rising `seq`, the vault one is the pair (time, id) so rows sharing a timestamp are never
// lost at a cut. `inFlight` holds the cursors a look read but has not yet served, so a look that dies costs
// no change and a re-read repeats nothing.

import { getDb } from '../../db/connection.js';
import { setConfigValue } from '../../config/config-value.js';

export interface Cursors {
  msgSeq: number; vaultAt: string; vaultId: string;
  // The keys of the owner's calendar the last look saw, or null while it has never been read at all.
  calendarKeys: string[] | null;
  workClosedAt: number; workId: string;
  contactAt: string; contactId: string;
}

export interface LookState {
  armed: boolean;
  cursors: Cursors;
  lastLookAt: number;
  // The moment the newest nightly report was last given fresh eyes; a report older than it starts nothing.
  lastFreshEyesAt: number;
  inFlight: { cursors: Cursors; labels: Record<string, string>; rereads: string[]; freshEyes?: true } | null;
}

/** Every cursor there is, at the value a look that read nothing holds. */
const blankCursors = (): Cursors => ({
  msgSeq: 0, vaultAt: '', vaultId: '', calendarKeys: null,
  workClosedAt: 0, workId: '', contactAt: '', contactId: '',
});

/** The look as it is before the switch is ever turned on: off, and nothing read yet. */
const blank = (): LookState => ({
  armed: false, cursors: blankCursors(), lastLookAt: 0, lastFreshEyesAt: 0, inFlight: null,
});

export function readLookState(): LookState {
  try {
    const row = getDb().prepare(`SELECT value FROM config WHERE key = 'look_state'`).get() as { value: string } | undefined;
    // A row saved by an older build is read as a partial state; whatever it never held takes its blank value.
    const s = row ? JSON.parse(row.value) as Partial<LookState> : blank();
    // A state saved before re-reads carries an in-flight look with no re-read list: it re-reads nothing.
    if (s.inFlight && !Array.isArray(s.inFlight.rereads)) s.inFlight = { ...s.inFlight, rereads: [] };
    const state = { ...blank(), ...s };
    // A cursor saved before a field existed holds none of it: each field missing reads as its blank value, so
    // no reader ever weighs an undefined one.
    state.cursors = { ...blankCursors(), ...state.cursors };
    if (state.inFlight) state.inFlight = { ...state.inFlight, cursors: { ...blankCursors(), ...state.inFlight.cursors } };
    return state;
  } catch {
    return blank();
  }
}

export function saveLookState(s: LookState): void {
  setConfigValue('look_state', JSON.stringify(s));
}
