// OLD SUMMARIES LEAVE THE VIEW IN BLOCKS. The selector walks the shown head one step older with every new
// summary once the block is full, so the head moves on every turn and everything after it is paid for again;
// older summaries leaving four at a time keeps the shown bytes in place for three additions out of four.

import { describe, it, expect } from 'vitest';
import { selectSummaries } from '../summaries-lane.js';

const DROP_STEP = 4;

/** The shape the prefix gate builds for this selector: ~2000-char pieces. */
function pieces(n: number): Array<{ xml: string }> {
  return Array.from({ length: n }, (_, i) => ({ xml: `<summary id="s-${i}">${'c'.repeat(2000)}</summary>` }));
}

// Ten pieces plus the block frame fit with half a piece of slack, so eleven never fit and ten always do.
const TEN_PIECE_BUDGET = 5475;
// Room for the newest piece and the frame that says the rest were left out, and nothing else.
const ONE_PIECE_BUDGET = 800;

const shown = (n: number, budget: number) => selectSummaries(pieces(n), budget);

describe('old summaries leave the view in blocks', () => {
  it('for every count from 12 to 40, the omitted count is a multiple of the drop step', () => {
    for (let n = 12; n <= 40; n++) {
      expect(shown(n, TEN_PIECE_BUDGET).omitted % DROP_STEP, `n=${n}`).toBe(0);
    }
  });

  it('adding a piece moves the shown head at most once in any four additions in a row', () => {
    const head: string[] = [];
    for (let n = 12; n <= 40; n++) head.push(shown(n, TEN_PIECE_BUDGET).chosen[0].xml);
    for (let i = 0; i + 4 < head.length; i++) {
      let changes = 0;
      for (let j = i + 1; j <= i + 4; j++) if (head[j] !== head[j - 1]) changes++;
      expect(changes, `additions ${12 + i} to ${16 + i}`).toBeLessThanOrEqual(1);
    }
  });

  it('the newest piece is always the last one shown', () => {
    for (let n = 12; n <= 40; n++) {
      expect(shown(n, TEN_PIECE_BUDGET).chosen.at(-1)?.xml).toBe(pieces(n)[n - 1].xml);
    }
  });

  it('a set that fits the budget whole is shown whole', () => {
    const all = pieces(8);
    expect(selectSummaries(all, TEN_PIECE_BUDGET)).toEqual({ chosen: all, omitted: 0 });
  });

  it('the omitted count says how many pieces fell out', () => {
    for (let n = 12; n <= 40; n++) {
      const { chosen, omitted } = shown(n, TEN_PIECE_BUDGET);
      expect(omitted, `n=${n}`).toBe(n - chosen.length);
    }
  });

  it('when only the newest fits, it is shown and the other one is said', () => {
    const { chosen, omitted } = shown(2, ONE_PIECE_BUDGET);
    expect(chosen).toEqual([pieces(2)[1]]);
    expect(omitted).toBe(1);
  });
});
