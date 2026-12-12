// The one place that words "what happened since T" for the owner: the dashboard's recap note and the
// Dreams report both call it. Facts only, no model call and no card of its own.

import { getReadOnlyDb } from '../db/connection.js';
import { unattendedWork } from '../inspect/unattended.js';
import { standingOwnerNotices } from '../healer/owner-notice-kinds.js';
import { renderInstant } from '../memory/message-stamp.js';

export function recapSince(sinceMs: number): string | null {
  const turns = unattendedWork(sinceMs).length;
  // The stored cost time is zoneless UTC text, so the cutoff converts in SQL, never in a JS date string.
  const { s: spend } = getReadOnlyDb()
    .prepare(`SELECT COALESCE(SUM(cost_usd), 0) AS s FROM cost_records WHERE created_at >= datetime(? / 1000, 'unixepoch')`)
    .get(sinceMs) as { s: number };
  const cards = standingOwnerNotices().filter((n) => n.cardClass === 'action').length;
  if (turns === 0 && spend < 0.01 && cards === 0) return null;
  const clauses: string[] = [];
  if (turns > 0) clauses.push(`${turns === 1 ? '1 piece' : `${turns} pieces`} of work ran without you (Vitals, While you were away)`);
  if (spend >= 0.01) clauses.push(`$${spend.toFixed(2)} spent`);
  const waiting = cards > 0 ? ` ${cards === 1 ? '1 card is' : `${cards} cards are`} waiting for you.` : '';
  return `Since ${renderInstant(sinceMs)}: ${clauses.length > 0 ? `${clauses.join(', ')}.` : ''}${waiting}`;
}
