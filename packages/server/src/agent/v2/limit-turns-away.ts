import { ownModel } from '../../memory/writer.js';
import { exceededBudget, WALL_ESTIMATE_USD } from '../../costs/budget.js';
import { routedSkipReasons } from '../../router/selector.js';

/** Park and release judge one number or the park flips: WALL_ESTIMATE_USD if pinned, router's if routed. */
export function limitTurnsAway(agentId: string, tier?: string | null, excluded: string[] = []): boolean {
  const model = ownModel(agentId);
  if (model !== 'auto') return exceededBudget(agentId, WALL_ESTIMATE_USD, model) !== null;
  return routedSkipReasons(tier, agentId, excluded, ['tools']).some((r) => r.skip === 'budget');
}
