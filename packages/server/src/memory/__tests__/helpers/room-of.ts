import { POST_BUDGET_LANES } from '../../lanes.js';
import type { TaskListView } from '../../work-board-lane.js';

/** A view that leaves the work board `tokens` of room, in the shape the assembler passes: an empty array so far,
 *  and the loop's declared appends on top. Below zero, the view is that much short of the appends. */
export function roomOf(tokens: number): TaskListView {
  const loop = ['lane.loop-tail', 'lane.deliveries']
    .reduce((t, id) => t + POST_BUDGET_LANES.find((l) => l.id === id)!.reserveTokens, 0);
  return { availableTokens: tokens + loop, emitted: [], blocks: [], liveRows: [] };
}
