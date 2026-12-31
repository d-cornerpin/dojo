// What paces both nightly rebuild passes: the agent not mid-turn, the budget, the no-overlap guard, and a span's refusal.

import { getDb } from '../db/connection.js';
import { checkBudget } from '../costs/budget.js';
import { activeRuns } from '../agent/shared-state.js';
import { requestPrice } from '../router/standing-filters.js';
import { markWaiting, spanKeyOf } from './writer.js';
import type { SummaryResult } from './summarize.js';

/** True while a rebuild run (nightly, or the boot-time start) is working; a second one steps aside. */
export const rebuildGuard = { running: false };

export function agentBusy(agentId: string): boolean {
  if (activeRuns.has(agentId)) return true;
  const row = getDb().prepare('SELECT status FROM agents WHERE id = ?').get(agentId) as { status: string } | undefined;
  return row?.status === 'working';
}

export function waitReason(agentId: string, modelId: string, inputTokens: number, outputTokens: number): string | null {
  if (agentBusy(agentId)) return 'the agent is mid-turn';
  const budget = checkBudget(agentId, requestPrice(modelId, inputTokens, outputTokens));
  return budget.allowed ? null : `the spending limit is reached (${budget.reason ?? 'budget'})`;
}

/** Marks a refusal that is about the span (too big, or nothing usable written), not the moment or the writer: this
 *  writer is not asked for the span again until its content changes. False for any other result. */
export function markRefusedSpan(agentId: string, writer: string, span: Parameters<typeof spanKeyOf>[0], r: SummaryResult): boolean {
  if (r.ok || r.stopped || !((r.tooBig && !r.noRoom && !r.forNow) || r.emptyAnswer)) return false;
  markWaiting(agentId, writer, spanKeyOf(span), 'cannot-hold');
  return true;
}
