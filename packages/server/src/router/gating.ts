// Router machinery stays dormant unless a live agent is on auto-routing; the
// per-turn gate is isAutoRouted (router-window.ts, preflight/turn-trigger.ts). Uncached: a cheap PK scan.

import { getDb } from '../db/connection.js';

/** The agents on automatic that still exist, as a condition on `agents`. */
export const LIVE_AUTO_AGENTS = "model_id IN ('auto', '__auto__') AND status != 'terminated'";

export function isAutoRouterInUse(): boolean {
  try {
    const row = getDb()
      .prepare(`SELECT EXISTS(SELECT 1 FROM agents WHERE ${LIVE_AUTO_AGENTS}) AS inUse`)
      .get() as { inUse: number };
    return row.inUse === 1;
  } catch {
    return false;
  }
}
