// What has been spent, and which limit it is over. A leaf: it reads the cost ledger and the budget rows and
// sends nothing, so router/standing-filters.ts can judge the budget without reaching the iMessage bridge
// (costs/budget.ts does).

import { getDb } from '../db/connection.js';
import { windowOf } from './budget-cards.js';
import { isUseSql } from '../techniques/versioning.js';
import { LOCAL_PROVIDER_TYPES, isOwnersNetworkUrl } from '../agent/stream-patience.js';

// Daily spend, cached for 5 seconds to avoid redundant SUM queries.

let dailySpendCache: { value: number; cachedAt: number } = { value: 0, cachedAt: 0 };
const DAILY_SPEND_CACHE_MS = 5000;

export function getDailySpend(): number {
  const now = Date.now();
  if (now - dailySpendCache.cachedAt < DAILY_SPEND_CACHE_MS) {
    return dailySpendCache.value;
  }

  const db = getDb();
  const row = db.prepare(`
    SELECT COALESCE(SUM(cost_usd), 0) as total
    FROM cost_records
    WHERE created_at >= datetime('now', '-1 day')
  `).get() as { total: number };

  dailySpendCache = { value: row.total, cachedAt: now };
  return row.total;
}

/** Invalidate the daily spend cache (call after recording a cost) */
export function invalidateDailySpendCache(): void {
  dailySpendCache.cachedAt = 0;
}

/** What one agent has spent since `datetime(since, modifier)`. */
export function agentSpendSince(agentId: string, since: string | number, modifier: string): number {
  return (getDb().prepare(`
    SELECT COALESCE(SUM(cost_usd), 0) as total FROM cost_records
    WHERE agent_id = ? AND created_at >= datetime(?, ?)
  `).get(agentId, since, modifier) as { total: number }).total;
}

// The budget table's per-agent spend for its period, over the period's one window.
export const agentPeriodSpend = (agentId: string, period: string): number => agentSpendSince(agentId, 'now', windowOf(period).sqlite);

/** What the turns that used a technique cost in the last `days` days: a use and a cost row share the agent's turn. */
export function techniqueSpendUsd(techniqueId: string, days = 30): number {
  return (getDb().prepare(`
    SELECT COALESCE(SUM(c.cost_usd), 0) AS total FROM cost_records c
    WHERE c.created_at >= datetime('now', ?) AND EXISTS (SELECT 1 FROM technique_usage u
      WHERE u.technique_id = ? AND u.agent_id = c.agent_id AND u.turn_number = c.turn_number AND ${isUseSql('u')})
  `).get(`-${days} days`, techniqueId) as { total: number }).total;
}

export interface ExceededBudget {
  budgetId: string;
  scope: 'global' | 'agent';
  period: string;
  spend: number;
  limitUsd: number;
}

/** A model costs nothing when its provider is local, it is priced 0 per unit, its token prices are both 0, or its
 *  server stands on the owner's own network with no price set above 0. */
export function costsNothing(modelId: string): boolean {
  const row = getDb().prepare(`SELECT m.cost_per_unit AS unit, m.pricing_unit AS priced, m.input_cost_per_m AS inM, m.output_cost_per_m AS outM,
    p.type AS type, p.base_url AS url FROM models m JOIN providers p ON p.id = m.provider_id WHERE m.id = ?`)
    .get(modelId) as { unit: number | null; priced: string; inM: number | null; outM: number | null; type: string; url: string | null } | undefined;
  if (!row) return false;
  if (row.unit === 0 || LOCAL_PROVIDER_TYPES.has(row.type)) return true;
  // Token prices say nothing about a model billed by the picture or the second.
  if (row.priced !== 'token' || row.unit || row.inM || row.outM) return false;
  return (row.inM === 0 && row.outM === 0) || (!!row.url && isOwnersNetworkUrl(row.url));
}

/** Which limit a call of `estimatedCost` would go over, or null. A call that costs nothing (an estimate of 0, or a free `modelId`) is never over a limit.
 *  `openUsd` is what work already started will still cost, of one agent or of all; `spend` in the answer leaves it out. */
export function exceededBudget(agentId: string, estimatedCost: number, modelId?: string, openUsd: (agentId?: string) => number = () => 0): ExceededBudget | null {
  if (estimatedCost <= 0 || (modelId && costsNothing(modelId))) return null;
  const db = getDb();
  const globalBudget = db.prepare(`SELECT limit_usd FROM budgets WHERE id = 'global_daily'`).get() as { limit_usd: number } | undefined;
  if (globalBudget) {
    const spend = getDailySpend();
    if (spend + openUsd() + estimatedCost > globalBudget.limit_usd) {
      return { budgetId: 'global_daily', scope: 'global', period: 'daily', spend, limitUsd: globalBudget.limit_usd };
    }
  }
  const agentBudget = db.prepare('SELECT limit_usd, period FROM budgets WHERE id = ?').get(`agent_${agentId}`) as { limit_usd: number; period: string } | undefined;
  if (agentBudget) {
    const spend = agentPeriodSpend(agentId, agentBudget.period);
    if (spend + openUsd(agentId) + estimatedCost > agentBudget.limit_usd) {
      return { budgetId: `agent_${agentId}`, scope: 'agent', period: agentBudget.period, spend, limitUsd: agentBudget.limit_usd };
    }
  }
  return null;
}
