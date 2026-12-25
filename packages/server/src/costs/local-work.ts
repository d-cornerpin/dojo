// What the free models' work would have cost at list price on the paid model used most in the period.

import type { CostSummary } from '@dojo/shared';
import { getDb } from '../db/connection.js';
import { costsNothing } from './spend.js';
import { periodToSql } from './tracker.js';

export function localWork(period: '24h' | '7d' | '30d' | 'all'): CostSummary['localWork'] {
  const groups = getDb().prepare(`
    SELECT cr.model_id AS modelId, m.name, m.input_cost_per_m AS inM, m.output_cost_per_m AS outM,
           SUM(cr.input_tokens + COALESCE(cr.cache_read_tokens, 0) + COALESCE(cr.cache_creation_tokens, 0)) AS i,
           SUM(cr.output_tokens) AS o, COUNT(*) AS n
    FROM cost_records cr JOIN models m ON m.id = cr.model_id
    WHERE 1=1 ${periodToSql(period).replace(/created_at/g, 'cr.created_at')}
    GROUP BY cr.model_id
  `).all() as Array<{ modelId: string; name: string; inM: number | null; outM: number | null; i: number; o: number; n: number }>;

  // Local tokens add up; the price model is the one that ran the most with both rates set, not both 0.
  let i = 0, o = 0, calls = 0;
  let price: { name: string; inM: number; outM: number } | null = null;
  for (const g of groups) {
    if (costsNothing(g.modelId)) { i += g.i; o += g.o; continue; }
    if (g.inM !== null && g.outM !== null && (g.inM > 0 || g.outM > 0) && g.n > calls) { calls = g.n; price = { name: g.name, inM: g.inM, outM: g.outM }; }
  }
  // No local tokens or no priced paid model leaves no figure; the rate is list, with no cache discount.
  if (i + o === 0 || !price) return null;
  return { usd: i * price.inM / 1_000_000 + o * price.outM / 1_000_000, priceModelName: price.name };
}
