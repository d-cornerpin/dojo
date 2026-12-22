// The one place that words "what happened since T": facts only, no model call.

import { getReadOnlyDb } from '../db/connection.js';
import { standingOwnerNotices } from '../healer/owner-notice-kinds.js';
import { renderClockTime } from '../memory/message-stamp.js';

export function recapSince(sinceMs: number): string | null {
  // cost_records times are zoneless UTC text, so the cutoff converts in SQL.
  const { s: spend } = getReadOnlyDb()
    .prepare(`SELECT COALESCE(SUM(cost_usd), 0) AS s FROM cost_records WHERE created_at >= datetime(? / 1000, 'unixepoch')`)
    .get(sinceMs) as { s: number };
  const cards = standingOwnerNotices().filter((n) => n.cardClass === 'action').length;
  if (spend < 0.01) return null;
  const waiting = cards > 0 ? ` ${cards === 1 ? '1 card is' : `${cards} cards are`} waiting for you.` : '';
  return `Since ${renderClockTime(sinceMs)}: $${spend.toFixed(2)} spent.${waiting}`;
}
