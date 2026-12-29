// Matches a commitment claim to open board work, so a status of listed work is not read as a new promise.
import { getDb } from '../../db/connection.js';
import { heldExpr } from '../../work/done/hold.js';
import { OWNER_TASK } from '../../work/store.js';
import { TERMINAL_STATE_NAMES } from '../../work/terminal-states.js';

/** Words of 6+ letters or digits outside ORDINARY, by stem; a claim names a row when they share one. */
const ORDINARY = new Set(['commitment', 'commitments', 'promise', 'tomorrow', 'reminder', 'follow', 'followup', 'tracker', 'recorded', 'logged', 'tracked', 'added', 'before', 'after', 'there', 'their', 'these', 'those', 'about', 'should', 'would', 'could', 'still', 'items', 'today']);
function distinctiveWords(s: string): Set<string> {
  return new Set((s.toLowerCase().match(/[a-z0-9]{6,}/g) ?? []).filter((w) => !ORDINARY.has(w)).map(stem));
}

// A word and its English plural reduce to the same stem, so the match is plural-blind.
function stem(w: string): string {
  if (/(ss|us|is)$/.test(w)) return w;                  // irregular: buses, classes, theses keep their s
  if (w.endsWith('ies')) return w.slice(0, -3) + 'y';    // studies → study
  if (/(sses|xes|zes|ches|shes)$/.test(w)) return w.slice(0, -2); // sibilant 'es' (a -ss/x/z/ch/sh base): processes→process, boxes→box
  return w.replace(/s$/, '');                            // a single trailing 's': invoices→invoice, licenses→license, receipts→receipt
}
export function namesOpenWork(claim: string, titles: readonly string[]): boolean {
  const said = distinctiveWords(claim);
  return said.size > 0 && titles.some((t) => [...distinctiveWords(t)].some((w) => said.has(w)));
}

const openSql = (a: string): string => `${a}.state NOT IN ('${TERMINAL_STATE_NAMES.join("','")}')`;
/** SQL: the row under alias `a` is open and brings its agent back by itself: a promise with a time, a task not paused without
 *  an end (the scheduler or the stall steps return to it), or either while its question stands before the owner. */
export const comesBackSql = (a: string): string => `${openSql(a)} AND (CASE WHEN ${a}.kind = 'commitment' THEN ${a}.next_attempt_at IS NOT NULL
  ELSE ${a}.paused_until IS NOT NULL OR (${a}.is_paused = 0 AND NOT ${heldExpr(a, 'paused')}) END
  OR EXISTS (SELECT 1 FROM work q WHERE q.root_kind = '${OWNER_TASK}' AND q.state = 'open' AND q.agent_id = ${a}.agent_id
    AND (q.parent_id = ${a}.id OR q.origin_turn = ${a}.origin_turn)))`;

/** Titles of this agent's board work opened before this moment and still open (with `comingBack`, only what brings it back
 *  by itself); a failed read returns none. */
export function openBoardTitlesBefore(agentId: string, sinceMs: number, comingBack = false): readonly string[] {
  try {
    return (getDb().prepare(
      `SELECT w.title FROM work w WHERE w.agent_id = ? AND w.opened_at < ? AND w.kind IN ('commitment','task','project')
         AND ${openSql('w')} AND w.title IS NOT NULL${comingBack ? ` AND ${comesBackSql('w')}` : ''}`,
    ).all(agentId, sinceMs) as Array<{ title: string }>).map((r) => r.title);
  } catch { return []; }
}

