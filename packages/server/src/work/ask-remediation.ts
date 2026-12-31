// The start-up heal of asks left `claimed` by a turn that ended. It owns no rule: `settleAsk` decides.
// Run after the boot staleness sweep (work-reaper.ts) and the crash hand-back.

import { getDb } from '../db/connection.js';
import { settleAsk } from './ask-settlement.js';
import { ORPHANED_CLAIM } from './orphaned-claims.js';

/** The actor recorded on every row the heal moves. */
const HEAL_ACTOR = 'boot-heal';
/** It reaches back only this far, so an old stranded claim is never answered late. */
const HEAL_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/** Asks of the last week still `claimed` by a turn that ended normally are settled again at finalize
 *  (a reply still on its way holds them). A gone or dead turn's ask is the crash arm's. */
export function healStuckClaims(): { candidates: number; closed: number; held: number; reopened: number; unchanged: number } {
  const stuck = getDb().prepare(
    `SELECT w.id AS id, w.agent_id AS agent_id, w.claimed_by_turn AS turn_number
       FROM work w
       LEFT JOIN turns t ON t.agent_id = w.agent_id AND t.turn_number = w.claimed_by_turn
      WHERE w.kind = 'ask' AND w.state = 'claimed' AND NOT ${ORPHANED_CLAIM} AND w.opened_at >= ?
      ORDER BY w.opened_at`,
  ).all(Date.now() - HEAL_WINDOW_MS) as Array<{ id: string; agent_id: string; turn_number: number }>;
  const counts = { candidates: stuck.length, closed: 0, held: 0, reopened: 0, unchanged: 0 };
  for (const row of stuck) {
    const v = settleAsk(row.id, { agentId: row.agent_id, turnNumber: row.turn_number, at: 'finalize', actorId: HEAL_ACTOR });
    if (v.verdict === 'closed' || v.verdict === 'held' || v.verdict === 'reopened') counts[v.verdict]++;
    else counts.unchanged++;
  }
  return counts;
}
