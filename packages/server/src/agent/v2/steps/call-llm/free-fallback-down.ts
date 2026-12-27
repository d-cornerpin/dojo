// An auto agent under the spending limit whose tried models were all free and failed, with the rest
// turned away by the limit, gets the limit's honest stop (`agent/v2/honest-stop.ts`), never the error path.
// The ladder's give-up sites pass their error through here; any other error comes back unchanged.

import { requestPrice } from '../../../../router/standing-filters.js';
import { limitTurnsAway } from '../../limit-turns-away.js';
import { AgentError } from '../../../errors.js';
import { FREE_FALLBACK_DOWN_CODE } from '../../honest-stop-lock.js';

export function freeFallbackDown(err: unknown, agentId: string, tier: string | null | undefined, tried: string[]): unknown {
  try {
    const ids = [...new Set(tried)];
    if (ids.length === 0 || ids.some((id) => requestPrice(id) > 0)) return err;   // a paid model failed: that is its own fault, not the limit's
    if (!limitTurnsAway(agentId, tier, ids)) return err;
    const why = err instanceof Error ? `: ${err.message}` : '';
    return new AgentError(`Today's spending limit is reached and no free model answered${why}`, agentId,
      { code: FREE_FALLBACK_DOWN_CODE, retryable: false, cause: err instanceof Error ? err : undefined });
  } catch {
    return err;
  }
}
