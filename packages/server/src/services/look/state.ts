// Where a look left off, in the one config row it owns. Every cursor is exact and bounded: the message one
// is the row's own rising `seq`, the vault one is the pair (time, id) so rows sharing a timestamp are never
// lost at a cut. `inFlight` holds the cursors a look read but has not yet served, so a look that dies costs
// no change and a re-read repeats nothing.

import { getDb } from '../../db/connection.js';
import { setConfigValue } from '../../config/config-value.js';
import { turnContext, turnStamp } from '../../agent/turn-context.js';

export interface Cursors {
  msgSeq: number; vaultAt: string; vaultId: string;
  // The keys of the owner's calendar the last look saw, or null while it has never been read at all.
  calendarKeys: string[] | null;
  // How far ahead the read reached that those keys were compared with; unbounded while unknown.
  calendarUntil?: number;
  // The calendars that read covered.
  calendarSet?: string;
  // When the last finished look's own turn ran: what the agent itself did then is not news to the next one.
  lookTurn?: { from: string; to: string };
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

/** The one answer to "is this done on a look": a look's page started the live turn, and no other turn is declared for it
 *  (a queued reply tried again declares its own). */
export function onALook(agentId: string): boolean {
  const live = turnContext(agentId), trigger = live?.triggerMessageId;
  return !!trigger && turnStamp(agentId).turnNumber === (live?.turnNumber ?? null) && !!getDb().prepare(`SELECT 1 FROM messages WHERE id = ? AND origin_intent = 'look'`).get(trigger);
}

export function readLookState(): LookState {
  try {
    const row = getDb().prepare(`SELECT value FROM config WHERE key = 'look_state'`).get() as { value: string } | undefined;
    // No row, or one that will not parse, is the blank state; a row is the blank with its own fields laid over it.
    return row ? { ...blank(), ...JSON.parse(row.value) as Partial<LookState> } : blank();
  } catch {
    return blank();
  }
}

export function saveLookState(s: LookState): void {
  setConfigValue('look_state', JSON.stringify(s));
}
