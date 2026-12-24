// The one place that words the cards waiting and what happened since T: facts only, no model call.

import { getReadOnlyDb } from '../db/connection.js';
import { standingOwnerNotices } from '../healer/owner-notice-kinds.js';
import { renderClockTime } from '../memory/message-stamp.js';

/** How many cards wait for the owner's action, in words; null when none. */
export function cardsWaiting(): string | null {
  const cards = standingOwnerNotices().filter((n) => n.cardClass === 'action').length;
  if (cards === 0) return null;
  return `${cards === 1 ? '1 card is' : `${cards} cards are`} waiting for you.`;
}

/** The dream report's recap; null when under one cent was spent since T. */
export function recapSince(sinceMs: number): string | null {
  // cost_records times are zoneless UTC text, so the cutoff converts in SQL.
  const { s: spend } = getReadOnlyDb()
    .prepare(`SELECT COALESCE(SUM(cost_usd), 0) AS s FROM cost_records WHERE created_at >= datetime(? / 1000, 'unixepoch')`)
    .get(sinceMs) as { s: number };
  if (spend < 0.01) return null;
  const cards = cardsWaiting();
  return `Since ${renderClockTime(sinceMs)}: $${spend.toFixed(2)} spent.${cards ? ` ${cards}` : ''}`;
}
