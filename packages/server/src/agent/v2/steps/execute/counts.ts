// The turn's per-call counters: parallel calls each hold their own copy of the state, so they count here and the
// executor adds once after them.

import { advance } from '../../state.js';
import type { ExecuteScratch } from './index.js';

export interface ExecuteCounts { executed: number; changed: number; loads: number }
export const noCounts = (): ExecuteCounts => ({ executed: 0, changed: 0, loads: 0 });

export function foldCounts(sc: ExecuteScratch): void {
  const { state, counted } = sc;
  sc.state = advance(state, {
    toolCallsExecutedThisTurn: state.toolCallsExecutedThisTurn + counted.executed,
    nonIdempotentCallsThisTurn: state.nonIdempotentCallsThisTurn + counted.changed,
    heavyLoadsThisTurn: state.heavyLoadsThisTurn + counted.loads,
  });
  sc.counted = noCounts();
}
