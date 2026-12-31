// ════════════════════════════════════════════════════════════════════════════════════════
// HL4 STEP 2 (2e), MERGER 2 — THE FOUR TRUTH GUARDS ARE ONE GUARD WITH FOUR PREDICATES.
//
// W27's census, §5.2: `reply-floors.ts` carries four blocks that ask the same question with
// four different nouns — "the reply asserts X, the ledger says not-X" — behind a
// BYTE-REPEATED prologue (a terminal reply, no tool calls, not inter-agent), each ending in
// its own `continueLoop`. Two of the four already delegate their decision to a named module
// (`claimed-delivery.ts`, `recorded-commitment.ts`); the other two inline theirs.
//
// THE MERGER IS A DELETION AND A DECLARATION. One prologue, one loop, four records that
// each declare their floor, their own extra gate and their decision. The order is not
// re-typed here either: it is SORTED by `STEER_PRECEDENCE`, the same authority 2a made the
// turn-ending family derive from — so the truth band's 10 → 11 → 12 → 13 cannot drift from
// the table that argues it.
//
// WHAT THIS SUITE DOES NOT DO IS RE-PROVE THE FOUR DECISIONS. They are already covered, and
// those suites are the preservation evidence for this merger: `contract.test.ts` (the
// RC-13.2 save-claim floor's four clauses, and the uncommitted-promise floor's two, one of
// which pins its SEQUENCE against `promise-floor`), `claimed-delivery-obligation.test.ts`,
// `an-unrecorded-promise-is-steered-only-when-no-work-landed.test.ts`,
// `grounding.test.ts`. What this suite proves is that there is now ONE guard, and that its
// order is the table's.
//
// RED at `ff1be2f`: the prologue is written four times and there is no declared set.
// ════════════════════════════════════════════════════════════════════════════════════════

import { describe, it, expect } from 'vitest';
import { STEER_PRECEDENCE, steerPriority } from '../../../steer-queue.js';
import { TRUTH_GUARDS } from '../reply-floors.js';

describe('§2 the declared predicates, ordered by the declared table', () => {
  it('the set is exactly the truth guards, in the truth band', () => {
    expect(TRUTH_GUARDS.map((g) => g.floor)).toEqual([
      'ungrounded-claim',     // 10: a claimed send whose send of this turn failed
      'delivery-denial',      // 11 — a denial the receipt ledger contradicts
      'failed-save-claim',    // 12 — a save every vault call rejected
      'uncommitted-promise',  // 13 — a recorded commitment the work ledger does not hold
      // 14 — THE ARM C FIND (2026-09-26). A FIFTH noun, and the merger's whole point is that adding
      // one is a table entry: same prologue, same loop, same exit. It reads THIS TURN'S TOOL RESULTS
      // rather than a ledger, because `dojo_report` writes no `deliveries` row and guard 10 is
      // therefore blind to it. Decision in `agent/v2/refused-delivery.ts`, like 10's and 13's.
      'false-delivery-claim',
      'unsourced-quote',      // 15: a quotation nothing read this turn contains
      'one-more-look',       // 16: a reply gives up, or claims all of what was read in part
    ]);
  });

  it('THE PROPERTY: the running order is `STEER_PRECEDENCE`\'s, and re-ranking moves it', () => {
    const running = TRUTH_GUARDS.map((g) => g.floor);
    const byTable = [...running].sort((a, b) => steerPriority(a) - steerPriority(b));
    expect(running).toEqual(byTable);
    const priorities = running.map(steerPriority);
    for (let i = 1; i < priorities.length; i++) {
      expect(priorities[i]).toBeGreaterThan(priorities[i - 1]);
    }
  });

  it('every guard names a floor the table ranks, and all four sit in the TRUTH band', () => {
    const declared = new Set(STEER_PRECEDENCE.map((f) => f.id));
    for (const g of TRUTH_GUARDS) {
      expect(declared.has(g.floor)).toBe(true);
      // The band is the argument: nothing outranks stopping a false claim from standing.
      expect(steerPriority(g.floor)).toBeLessThan(20);
    }
  });

  it('the whole truth band is here — no fifth guard is hiding outside the set', () => {
    const truthBand = STEER_PRECEDENCE.filter((f) => f.priority < 20).map((f) => f.id);
    expect(TRUTH_GUARDS.map((g) => g.floor)).toEqual(truthBand);
  });
});
